package org.mage.proxy;

import com.google.gson.JsonObject;
import mage.constants.TableState;
import mage.view.RoomUsersView;
import mage.view.TableView;

import java.util.Collection;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Lobby and active-game summary for the admin-only activity snapshot.
 *
 * <p>The proxy learns the main room only through a session's {@code getTables}/{@code getRoomUsers}
 * poll, so the lobby is a per-session observation, never process state. The nightly backup guard
 * needs a signal it can trust before stopping the server for an H2 snapshot: a tournament that is
 * BETWEEN games keeps its table in the lobby with {@code numberActiveGames} at 0, so a
 * games-in-progress counter alone cannot see it and the stop silently discards the bracket.
 *
 * <p>Nothing here is exposed on an unauthenticated route: {@link Main#serveAdmin} is the only
 * caller, and that route exists only when an admin token is configured.
 */
final class LobbyActivity {

    /**
     * A lobby publish runs every 2 s, and every 20 s while the session is in a game. Older than
     * this and the observation is reported as stale so an operator (and the backup alert) can
     * tell a quiet lobby from a proxy that stopped looking.
     */
    static final long STALE_AFTER_MS = 90_000;

    private LobbyActivity() {
    }

    /** One session's last successful view of the main room. Immutable. */
    static final class Snapshot {

        final long observedAt;
        /** Every table in the main room, with the state the server reported (null tolerated). */
        final Map<UUID, TableState> tables;
        /** The subset of {@link #tables} that the server flagged as a tournament table. */
        final Set<UUID> tournaments;
        /** The room's own running-game counter ({@code RoomUsersView.numberActiveGames}). */
        final int roomActiveGames;

        Snapshot(long observedAt, Map<UUID, TableState> tables, Set<UUID> tournaments, int roomActiveGames) {
            this.observedAt = observedAt;
            this.tables = Collections.unmodifiableMap(new LinkedHashMap<>(tables));
            this.tournaments = Collections.unmodifiableSet(new LinkedHashSet<>(tournaments));
            this.roomActiveGames = Math.max(0, roomActiveGames);
        }

        /**
         * Summarize one successful lobby poll. A tournament table is counted as live from the
         * moment it appears (WAITING/READY_TO_START included: players are already committed to
         * it) until it reports FINISHED; between rounds it stays DUELING, which is exactly the
         * window the backup used to destroy.
         */
        static Snapshot of(Collection<TableView> tables, RoomUsersView users, long now) {
            Map<UUID, TableState> states = new LinkedHashMap<>();
            Set<UUID> tournaments = new LinkedHashSet<>();
            if (tables != null) {
                for (TableView table : tables) {
                    if (table == null || table.getTableId() == null) {
                        continue;
                    }
                    states.put(table.getTableId(), table.getTableState());
                    if (table.isTournament()) {
                        tournaments.add(table.getTableId());
                    }
                }
            }
            int activeGames = users == null ? 0 : users.getNumberActiveGames();
            return new Snapshot(now, states, tournaments, activeGames);
        }
    }

    /** A tournament table is live until the server marks it FINISHED. */
    static boolean isLiveTournament(TableState state) {
        return state != null && state != TableState.FINISHED;
    }

    /**
     * The {@code lobby} object of the admin payload (and the source of the top-level
     * {@code tables}/{@code activeGames} counts).
     *
     * <p>Every session sees the same main room, so the freshest snapshot is authoritative: a
     * session that just logged in cannot be allowed to hide a table that another session already
     * published. Games in progress are unioned across sessions because one game can be played by
     * one session and watched by another. {@code busy} is what the backup guard reads: any table
     * (a tournament between games included) or any running game means "do not stop the server".
     */
    static JsonObject aggregate(Collection<Snapshot> snapshots, Collection<UUID> sessionGameIds, long now) {
        Snapshot freshest = null;
        int reporting = 0;
        if (snapshots != null) {
            for (Snapshot snapshot : snapshots) {
                if (snapshot == null) {
                    continue;
                }
                reporting++;
                if (freshest == null || snapshot.observedAt > freshest.observedAt) {
                    freshest = snapshot;
                }
            }
        }
        boolean observed = freshest != null;
        long ageMs = observed ? Math.max(0, now - freshest.observedAt) : -1;
        boolean stale = !observed || ageMs > STALE_AFTER_MS;

        int tables = 0;
        int tournamentTables = 0;
        int liveTournaments = 0;
        int waitingTables = 0;
        int roomActiveGames = 0;
        if (observed) {
            tables = freshest.tables.size();
            tournamentTables = freshest.tournaments.size();
            roomActiveGames = freshest.roomActiveGames;
            for (TableState state : freshest.tables.values()) {
                if (state == TableState.WAITING || state == TableState.READY_TO_START) {
                    waitingTables++;
                }
            }
            for (UUID id : freshest.tournaments) {
                if (isLiveTournament(freshest.tables.get(id))) {
                    liveTournaments++;
                }
            }
        }
        int sessionGames = sessionGameIds == null ? 0 : sessionGameIds.size();
        int activeGames = Math.max(sessionGames, roomActiveGames);
        // A stale table list still blocks: skipping one backup is cheap, killing a live bracket is
        // not. `stale` lets the caller alert instead of guessing.
        boolean busy = tables > 0 || activeGames > 0;

        JsonObject out = new JsonObject();
        out.addProperty("observed", observed);
        out.addProperty("stale", stale);
        out.addProperty("observedSecondsAgo", observed ? ageMs / 1000 : -1);
        out.addProperty("sessionsReporting", reporting);
        out.addProperty("tables", tables);
        out.addProperty("tournamentTables", tournamentTables);
        out.addProperty("liveTournaments", liveTournaments);
        out.addProperty("waitingTables", waitingTables);
        out.addProperty("activeGames", activeGames);
        out.addProperty("sessionGamesInProgress", sessionGames);
        out.addProperty("busy", busy);
        return out;
    }
}
