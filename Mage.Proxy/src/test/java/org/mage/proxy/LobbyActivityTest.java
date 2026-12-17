package org.mage.proxy;

import com.google.gson.JsonObject;
import mage.constants.TableState;
import org.junit.jupiter.api.Test;

import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * The admin activity snapshot is what the nightly backup guard reads before it stops the server.
 * Its one non-negotiable property: a tournament that is BETWEEN games must read as busy, because
 * the stop discards the bracket and no {@code gamesInProgress} counter can see it.
 */
class LobbyActivityTest {

    private static final long NOW = 1_700_000_000_000L;

    private static LobbyActivity.Snapshot snapshot(long at, Map<UUID, TableState> tables,
                                                   UUID... tournamentIds) {
        return new LobbyActivity.Snapshot(at, tables, new LinkedHashSet<>(Arrays.asList(tournamentIds)), 0);
    }

    private static Map<UUID, TableState> table(UUID id, TableState state) {
        Map<UUID, TableState> out = new LinkedHashMap<>();
        out.put(id, state);
        return out;
    }

    /** The regression the whole unit exists for: a bracket between rounds, activeGames == 0. */
    @Test
    void aTournamentBetweenGamesIsBusy() {
        UUID tableId = UUID.randomUUID();
        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(NOW, table(tableId, TableState.DUELING), tableId)),
                Collections.emptySet(), NOW);

        assertTrue(lobby.get("observed").getAsBoolean());
        assertFalse(lobby.get("stale").getAsBoolean());
        assertEquals(1, lobby.get("tables").getAsInt());
        assertEquals(1, lobby.get("tournamentTables").getAsInt());
        assertEquals(1, lobby.get("liveTournaments").getAsInt());
        assertEquals(0, lobby.get("activeGames").getAsInt(), "no game is running between rounds");
        assertTrue(lobby.get("busy").getAsBoolean(), "a live bracket must block the backup stop");
    }

    /** Every pre-FINISHED tournament state is live: drafting and constructing have no game yet. */
    @Test
    void everyUnfinishedTournamentStateIsLive() {
        for (TableState state : TableState.values()) {
            assertEquals(state != TableState.FINISHED, LobbyActivity.isLiveTournament(state),
                    "state " + state);
        }
        assertFalse(LobbyActivity.isLiveTournament(null));
    }

    @Test
    void waitingAndReadyTournamentTablesAreCounted() {
        UUID waiting = UUID.randomUUID();
        UUID ready = UUID.randomUUID();
        Map<UUID, TableState> tables = new LinkedHashMap<>();
        tables.put(waiting, TableState.WAITING);
        tables.put(ready, TableState.READY_TO_START);
        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(NOW, tables, waiting, ready)), Collections.emptySet(), NOW);

        assertEquals(2, lobby.get("tables").getAsInt());
        assertEquals(2, lobby.get("liveTournaments").getAsInt());
        assertEquals(2, lobby.get("waitingTables").getAsInt());
        assertTrue(lobby.get("busy").getAsBoolean());
    }

    /** A finished table still exists server-side; skipping one backup is cheaper than a bad stop. */
    @Test
    void aFinishedTableStillBlocksTheStop() {
        UUID tableId = UUID.randomUUID();
        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(NOW, table(tableId, TableState.FINISHED), tableId)),
                Collections.emptySet(), NOW);

        assertEquals(1, lobby.get("tables").getAsInt());
        assertEquals(0, lobby.get("liveTournaments").getAsInt());
        assertTrue(lobby.get("busy").getAsBoolean());
    }

    /**
     * Every session sees the same main room: two sessions must not double the table count, and a
     * login that has not polled yet must not hide a table the other session already published.
     */
    @Test
    void theFreshestSnapshotWinsAndTablesAreNotDoubleCounted() {
        UUID a = UUID.randomUUID();
        UUID b = UUID.randomUUID();
        Map<UUID, TableState> both = new LinkedHashMap<>();
        both.put(a, TableState.DUELING);
        both.put(b, TableState.WAITING);

        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(NOW - 1000, both), snapshot(NOW, both)),
                Collections.emptySet(), NOW);

        assertEquals(2, lobby.get("sessionsReporting").getAsInt());
        assertEquals(2, lobby.get("tables").getAsInt(), "two sessions, two distinct tables");
    }

    @Test
    void aStaleObservationIsFlagged() {
        UUID tableId = UUID.randomUUID();
        long old = NOW - LobbyActivity.STALE_AFTER_MS - 1;
        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(old, table(tableId, TableState.DUELING), tableId)),
                Collections.emptySet(), NOW);

        assertTrue(lobby.get("observed").getAsBoolean());
        assertTrue(lobby.get("stale").getAsBoolean());
        assertTrue(lobby.get("observedSecondsAgo").getAsLong() >= 90);
        assertTrue(lobby.get("busy").getAsBoolean(), "a stale table list still blocks the stop");
    }

    @Test
    void noProxySessionIsReportedAsUnobserved() {
        JsonObject lobby = LobbyActivity.aggregate(Collections.emptyList(), Collections.emptySet(), NOW);

        assertFalse(lobby.get("observed").getAsBoolean());
        assertTrue(lobby.get("stale").getAsBoolean());
        assertEquals(-1, lobby.get("observedSecondsAgo").getAsLong());
        assertEquals(0, lobby.get("tables").getAsInt());
        assertEquals(0, lobby.get("activeGames").getAsInt());
        assertFalse(lobby.get("busy").getAsBoolean());
    }

    /** A session in a game is activity even when no lobby frame was observed. */
    @Test
    void gamesInProgressAreCountedWithoutALobbyObservation() {
        JsonObject lobby = LobbyActivity.aggregate(Collections.emptyList(),
                List.of(UUID.randomUUID(), UUID.randomUUID()), NOW);

        assertEquals(2, lobby.get("activeGames").getAsInt());
        assertEquals(2, lobby.get("sessionGamesInProgress").getAsInt());
        assertTrue(lobby.get("busy").getAsBoolean());
    }

    /** The room's own counter is authoritative when it is higher than what the session tracks. */
    @Test
    void theRoomGameCounterIsNotLoweredByTheSessionView() {
        UUID tableId = UUID.randomUUID();
        LobbyActivity.Snapshot observed = new LobbyActivity.Snapshot(NOW,
                table(tableId, TableState.DUELING), Collections.emptySet(), 3);
        JsonObject lobby = LobbyActivity.aggregate(List.of(observed), Collections.emptySet(), NOW);

        assertEquals(3, lobby.get("activeGames").getAsInt());
        assertTrue(lobby.get("busy").getAsBoolean());
    }

    /** Shape guard: the backup guard reads these keys; printing the frame keeps the sample honest. */
    @Test
    void thePayloadShapeIsStable() {
        UUID tableId = UUID.randomUUID();
        JsonObject lobby = LobbyActivity.aggregate(
                List.of(snapshot(NOW, table(tableId, TableState.DUELING), tableId)),
                Collections.emptySet(), NOW);

        assertEquals(List.of("observed", "stale", "observedSecondsAgo", "sessionsReporting",
                        "tables", "tournamentTables", "liveTournaments", "waitingTables",
                        "activeGames", "sessionGamesInProgress", "busy"),
                List.copyOf(lobby.keySet()));
        System.out.println("admin-lobby-sample " + lobby);
    }
}
