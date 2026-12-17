/**
 * Tournament directory / follow / elimination panel for TV Mode.
 *
 * No props: the panel reads the live session from the global store and calls
 * the pinned controller surface. It is mounted by `TvModeDialog` both on the
 * setup screen (tournament directory) and while an event is targeted (follow
 * status, player picker, waiting, elimination and final standings).
 *
 * All policy decisions (which events are listed, who leads, which game to
 * watch) stay in `discovery.ts` / the controller; this file only renders the
 * session and forwards the viewer's explicit choices. Selecting a specific
 * player is a two-step choice: the event becomes the followed target and the
 * picker below lists its participants, so every pick goes through
 * `tvChooseFollow('player', playerId)` on the already-followed event.
 */
import { useState, type ReactNode } from 'react'
import type { TableView, TournamentPlayerView } from '../../net/types'
import Button from '../../ui/Button'
import Chip from '../../ui/Chip'
import EmptyState from '../../ui/EmptyState'
import Icon from '../../ui/Icon'
import { useTranslation } from '../../i18n'
import { useStore } from '../../state/store'
import { stateLabel } from '../lobbyUtils'
import TournamentStandings from '../TournamentStandings'
import {
  tvChooseFollow,
  tvClose,
  tvLoosenCriteria,
  tvRefreshTournament,
  tvSelectTournament,
  tvShowSetup,
} from './controller'
import type { TvTournamentTarget } from './contract'
import { filterTournamentDirectory } from './discovery'
import './TvTournamentPanel.css'

/** Events whose games are under way; every other directory row is upcoming. */
const ACTIVE_EVENT_STATES: ReadonlySet<string> = new Set(['DUELING', 'DRAFTING'])

function isActiveEvent(table: TableView): boolean {
  return ACTIVE_EVENT_STATES.has(table.tableState)
}

/**
 * The id the tournament view is fetched with. A lobby tournament row's
 * `tableId` is the event table, not the tournament, so the additive
 * `tournamentId` is the only valid id. Older rows without it keep the old
 * fallback (the table id); their event view cannot be fetched, which is the
 * pre-existing stock-server limitation.
 */
export function eventTournamentId(table: TableView): string {
  const id = table.tournamentId
  return id != null && id !== '' ? id : table.tableId
}

/**
 * Player count for a directory row. `seatsInfo` is the server's occupancy
 * display for the row; when it is absent (older/partial views) fall back to
 * the occupied seats we actually received.
 */
function eventPlayerCount(table: TableView): string {
  const info = table.seatsInfo?.trim()
  if (info) return info
  return String(table.seats.filter((seat) => seat.playerName).length)
}

/** Rating used for display ordering; zero means "no measured rating". */
function ratingOf(player: TournamentPlayerView, limited: boolean): number {
  const rating = limited ? player.limitedRating : player.generalRating
  return typeof rating === 'number' && Number.isFinite(rating) && rating > 0 ? rating : 0
}

/**
 * Display order: points desc, then the event's rating desc, then name. The
 * controller owns the real leader tiebreak (drawn once, then kept while the
 * followed player stays in the leading tie); the panel only needs a stable,
 * non-random order for its lists.
 */
function sortPlayersForDisplay(
  players: TournamentPlayerView[],
  limited: boolean,
): TournamentPlayerView[] {
  return [...players].sort((a, b) => {
    const points = (b.points ?? 0) - (a.points ?? 0)
    if (points !== 0) return points
    const rating = ratingOf(b, limited) - ratingOf(a, limited)
    if (rating !== 0) return rating
    return a.name.localeCompare(b.name)
  })
}

/** The leader a viewer should see: still in the event, points then rating. */
function displayLeader(
  players: TournamentPlayerView[],
  limited: boolean,
): TournamentPlayerView | null {
  const eligible = players.filter((player) => player.eliminated !== true && player.quit !== true)
  if (eligible.length === 0) return null
  return sortPlayersForDisplay(eligible, limited)[0]
}

function followLabel(
  target: TvTournamentTarget,
  players: TournamentPlayerView[],
  t: ReturnType<typeof useTranslation>['t'],
): string {
  if (target.follow === 'leader') return t('tv', 'status_following_leader')
  if (target.follow === 'random') return t('tv', 'status_following_event', { name: target.name })
  const player = players.find((entry) => entry.playerId === target.playerId)
  return player != null
    ? t('tv', 'status_following_player', { name: player.name })
    : t('tv', 'follow_player')
}

export default function TvTournamentPanel() {
  const { t } = useTranslation()
  const tv = useStore((s) => s.tv)
  const tables = useStore((s) => s.lobby?.tables)
  const [openEventId, setOpenEventId] = useState<string | null>(null)
  const [pickingAnotherPlayer, setPickingAnotherPlayer] = useState(false)

  if (tv == null) return null

  const target = tv.tournament
  const view = tv.tournamentView
  // A previous event's snapshot must not populate this event's player list.
  const viewMatches =
    target != null && view != null
    && (target.name === '' || view.tournamentName === target.name)
  const players = viewMatches ? (view?.players ?? []) : []
  const followedTable = target == null
    ? undefined
    : (tables ?? []).find(
        (table) => table.isTournament === true
          && (table.tournamentId === target.tournamentId || table.tableId === target.tournamentId),
      )
  const limited =
    followedTable?.limited === true || /limited/i.test(view?.tournamentType ?? '')
  const sortedPlayers = sortPlayersForDisplay(players, limited)
  const leader = displayLeader(players, limited)
  const currentSeats = tv.current?.seats ?? []
  const seatPlayerIds = currentSeats
    .map((seat) => seat.playerId)
    .filter((id): id is string => id != null && id !== '')
  const seatIdsKnown = seatPlayerIds.length > 0
  // The primary target (player or leader) has no running game, so the game on
  // screen is the controller's temporary random pick. Without seat
  // identities we cannot prove that, so the panel does not claim it.
  const temporaryGame =
    target != null
    && tv.current != null
    && seatIdsKnown
    && ((target.follow === 'player'
      && target.playerId != null
      && !seatPlayerIds.includes(target.playerId))
      || (target.follow === 'leader'
        && leader?.playerId != null
        && !seatPlayerIds.includes(leader.playerId)))
  const statusLabel = target == null ? '' : followLabel(target, players, t)

  const renderTargetHeader = () => {
    if (target == null) return null
    return (
      <div className="tv-tournament-target-head">
        <div className="tv-tournament-target-title">
          <Icon name="trophy" size={15} />
          <h4 className="tv-tournament-name" data-testid="tv-tournament-name">{target.name}</h4>
          <Chip size="xs" tone="brand" data-testid="tv-tournament-follow-mode">{statusLabel}</Chip>
          {tv.broad && (
            <Chip size="xs" tone="warn" data-testid="tv-tournament-broad">
              {t('tv', 'status_broad')}
            </Chip>
          )}
          {temporaryGame && (
            <Chip
              size="xs"
              tone="warn"
              icon="dice"
              data-testid="tv-temporary-game"
              title={t('tv', 'waiting_for_game_hint')}
            >
              {t('tv', 'waiting_for_game')}
            </Chip>
          )}
        </div>
        <Button
          variant="subtle"
          size="sm"
          icon="refresh"
          data-testid="tv-tournament-refresh"
          title={t('common', 'refresh')}
          onClick={tvRefreshTournament}
        >
          {t('common', 'refresh')}
        </Button>
      </div>
    )
  }

  const renderDirectory = () => {
    const directory = filterTournamentDirectory(tables ?? [], tv.criteria)
    return (
      <div className="tv-tournament-directory" data-testid="tv-tournament-directory">
        {directory.length === 0 ? (
          <EmptyState size="sm" icon="trophy" data-testid="tv-tournament-empty">
            {t('tv', 'no_tournaments')}
          </EmptyState>
        ) : (
          <ul className="tv-tournament-list">
            {directory.map((table) => {
              const active = isActiveEvent(table)
              const open = openEventId === table.tableId
              return (
                <li
                  key={table.tableId}
                  className={`tv-tournament-entry${open ? ' is-open' : ''}`}
                  data-testid="tv-tournament-entry"
                >
                  <Button
                    variant="subtle"
                    block
                    className="tv-tournament-item"
                    data-testid="tv-tournament-item"
                    data-tournament-id={table.tableId}
                    data-state={active ? 'active' : 'upcoming'}
                    aria-expanded={active ? open : undefined}
                    onClick={() => {
                      if (active) {
                        setOpenEventId(open ? null : table.tableId)
                        return
                      }
                      // Upcoming events have no running game yet: enter the
                      // event-scoped waiting state instead of joining a table.
                      setOpenEventId(null)
                      tvSelectTournament(eventTournamentId(table), table.tableName, 'random')
                    }}
                  >
                    <span className="tv-tournament-item-main">
                      <span className="tv-tournament-item-name">
                        <Icon name="trophy" size={14} />
                        {table.tableName}
                      </span>
                      <span className="tv-tournament-item-meta">
                        <span className="tv-tournament-type">{table.gameType}</span>
                        <Chip size="xs" tone={active ? 'ok' : 'neutral'} solid={active}>
                          {stateLabel(t, table.tableState)}
                        </Chip>
                        <Chip size="xs" icon="users">{eventPlayerCount(table)}</Chip>
                      </span>
                    </span>
                    <span className="tv-tournament-item-go" aria-hidden="true">
                      {t('tv', 'follow_event')}
                      <Icon name="chevronRight" size={14} />
                    </span>
                  </Button>
                  {active && open && (
                    <div
                      className="tv-tournament-follow"
                      role="group"
                      aria-label={t('tv', 'follow_event')}
                      data-testid="tv-tournament-follow-options"
                    >
                      <Button
                        size="sm"
                        variant="soft"
                        icon="user"
                        data-testid="tv-follow-player"
                        onClick={() => {
                          setOpenEventId(null)
                          tvSelectTournament(eventTournamentId(table), table.tableName, 'player')
                        }}
                      >
                        {t('tv', 'follow_player')}
                      </Button>
                      <Button
                        size="sm"
                        variant="soft"
                        icon="crown"
                        data-testid="tv-follow-leader"
                        onClick={() => {
                          setOpenEventId(null)
                          tvSelectTournament(eventTournamentId(table), table.tableName, 'leader')
                        }}
                      >
                        {t('tv', 'follow_leader')}
                      </Button>
                      <Button
                        size="sm"
                        variant="soft"
                        icon="dice"
                        data-testid="tv-follow-random"
                        onClick={() => {
                          setOpenEventId(null)
                          tvSelectTournament(eventTournamentId(table), table.tableName, 'random')
                        }}
                      >
                        {t('tv', 'follow_random')}
                      </Button>
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        <div className="tv-tournament-actions">
          <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
            {t('tv', 'exit')}
          </Button>
        </div>
      </div>
    )
  }

  const renderPlayerPicker = () => (
    <div className="tv-tournament-target" data-testid="tv-player-pick">
      {renderTargetHeader()}
      <h4 className="tv-tournament-heading">{t('tv', 'choose_player')}</h4>
      {leader != null && (
        <div className="tv-tournament-leader" data-testid="tv-current-leader">
          <span className="tv-tournament-leader-name">
            <Icon name="crown" size={14} />
            {leader.name}
          </span>
          <span className="tv-tournament-leader-points">
            {leader.points} {t('lobby', 'leaderboard_col_points')}
          </span>
          <Button
            size="sm"
            variant="soft"
            data-testid="tv-follow-leader"
            onClick={() => {
              setPickingAnotherPlayer(false)
              tvChooseFollow('leader')
            }}
          >
            {t('tv', 'follow_leader')}
          </Button>
        </div>
      )}
      {!viewMatches ? (
        <p className="tv-tournament-note" data-testid="tv-player-list-loading">
          {t('common', 'loading')}
        </p>
      ) : sortedPlayers.length === 0 ? (
        <EmptyState size="sm" icon="users">{t('lobby', 'standings_empty')}</EmptyState>
      ) : (
        <ul className="tv-tournament-players" data-testid="tv-player-list">
          {sortedPlayers.map((player, index) => {
            const selectable =
              player.playerId != null
              && player.playerId !== ''
              && player.eliminated !== true
              && player.quit !== true
            return (
              <li key={player.playerId ?? `${player.name}-${index}`}>
                <Button
                  variant="subtle"
                  block
                  className="tv-tournament-player"
                  data-testid="tv-player-option"
                  data-player-id={player.playerId ?? undefined}
                  disabled={!selectable}
                  onClick={() => {
                    if (player.playerId == null || player.playerId === '') return
                    setPickingAnotherPlayer(false)
                    tvChooseFollow('player', player.playerId)
                  }}
                >
                  <span className="tv-tournament-player-name">{player.name}</span>
                  <span className="tv-tournament-player-points">
                    {player.points} {t('lobby', 'leaderboard_col_points')}
                  </span>
                  {player.results && (
                    <span className="tv-tournament-player-results" title={player.results}>
                      {player.results}
                    </span>
                  )}
                  {player.eliminated === true && (
                    <Chip size="xs" tone="err">{t('lobby', 'table_state_eliminated')}</Chip>
                  )}
                  {player.eliminated !== true && player.quit === true && (
                    <Chip size="xs" tone="err">{t('lobby', 'standings_quit_badge')}</Chip>
                  )}
                  <Icon name="user" size={13} />
                </Button>
              </li>
            )
          })}
        </ul>
      )}
      {viewMatches && players.some((player) => player.playerId == null) && (
        <p className="tv-tournament-note">{t('tv', 'unsupported_server')}</p>
      )}
      <div className="tv-tournament-actions">
        <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
          {t('tv', 'exit')}
        </Button>
      </div>
    </div>
  )

  const renderEliminated = () => {
    const eliminatedName =
      tv.eliminated?.playerName
      ?? sortedPlayers.find((player) => player.playerId === target?.playerId)?.name
      ?? ''
    return (
      <div className="tv-tournament-target" data-testid="tv-eliminated">
        {renderTargetHeader()}
        <h4 className="tv-tournament-heading">
          {t('tv', 'eliminated_title', { name: eliminatedName })}
        </h4>
        <p className="tv-tournament-note">{t('tv', 'eliminated_body')}</p>
        <div className="tv-tournament-actions">
          <Button
            variant="primary"
            data-testid="tv-eliminated-choose-player"
            onClick={() => setPickingAnotherPlayer(true)}
          >
            {t('tv', 'choose_another_player')}
          </Button>
          <Button
            variant="soft"
            data-testid="tv-follow-random"
            onClick={() => {
              setPickingAnotherPlayer(false)
              tvChooseFollow('random')
            }}
          >
            {t('tv', 'switch_to_random')}
          </Button>
          <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
            {t('tv', 'exit')}
          </Button>
        </div>
      </div>
    )
  }

  const renderComplete = () => {
    const finalView = tv.tournamentView
    const finalPlayers = finalView?.players ?? []
    const finalSorted = sortPlayersForDisplay(finalPlayers, limited)
    return (
      <div className="tv-tournament-target" data-testid="tv-tournament-complete">
        <div className="tv-tournament-target-head">
          <div className="tv-tournament-target-title">
            <Icon name="trophy" size={15} />
            <h4 className="tv-tournament-name">
              {finalView?.tournamentName ?? target?.name ?? ''}
            </h4>
          </div>
        </div>
        <h4 className="tv-tournament-heading">
          {t('tv', 'tournament_complete')} — {t('tv', 'final_standings')}
        </h4>
        <div className="tv-tournament-standings" data-testid="tv-final-standings">
          {finalView == null ? (
            <EmptyState size="sm" icon="trophy">{t('lobby', 'standings_empty')}</EmptyState>
          ) : (
            <TournamentStandings players={finalPlayers} sortedPlayers={finalSorted} />
          )}
        </div>
        <div className="tv-tournament-actions">
          <Button variant="soft" data-testid="tv-choose-another" onClick={tvShowSetup}>
            {t('tv', 'choose_another_tournament')}
          </Button>
          <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
            {t('tv', 'exit')}
          </Button>
        </div>
      </div>
    )
  }

  const renderWaiting = () => {
    const noGames = tv.waiting === 'no-games'
    return (
      <div className="tv-tournament-target">
        {renderTargetHeader()}
        <div
          className="tv-tournament-waiting"
          data-testid={noGames ? 'tv-tournament-no-games' : 'tv-tournament-waiting'}
        >
          <p className="tv-tournament-waiting-title">
            {noGames ? t('tv', 'no_games') : t('tv', 'waiting_for_game')}
          </p>
          <p className="tv-tournament-note">
            {noGames ? t('tv', 'no_games_hint') : t('tv', 'waiting_for_game_hint')}
          </p>
          {noGames && !tv.broad && (
            <Button
              size="sm"
              variant="soft"
              icon="zap"
              data-testid="tv-loosen-criteria"
              onClick={tvLoosenCriteria}
            >
              {t('tv', 'loosen_criteria')}
            </Button>
          )}
          {tv.broad && <p className="tv-tournament-note">{t('tv', 'broad_notice')}</p>}
        </div>
        <div className="tv-tournament-actions">
          <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
            {t('tv', 'exit')}
          </Button>
        </div>
      </div>
    )
  }

  const renderStatus = () => (
    <div className="tv-tournament-target">
      {renderTargetHeader()}
      {tv.held != null && <p className="tv-tournament-note">{t('tv', 'held_result')}</p>}
      <div className="tv-tournament-actions">
        <Button variant="subtle" data-testid="tv-panel-exit" onClick={tvClose}>
          {t('tv', 'exit')}
        </Button>
      </div>
    </div>
  )

  let content: ReactNode
  if (tv.kind === 'tournament-complete') {
    // No automatic replacement event and no player prompt: the event is over.
    content = renderComplete()
  } else if (target == null) {
    content = renderDirectory()
  } else if (tv.kind === 'eliminated' && !pickingAnotherPlayer) {
    content = renderEliminated()
  } else if (target.follow === 'player' && (target.playerId == null || pickingAnotherPlayer)) {
    content = renderPlayerPicker()
  } else if (tv.kind === 'waiting') {
    content = renderWaiting()
  } else {
    content = renderStatus()
  }

  return (
    <div className="tv-tournament-panel" data-testid="tv-tournament-panel">
      {content}
    </div>
  )
}
