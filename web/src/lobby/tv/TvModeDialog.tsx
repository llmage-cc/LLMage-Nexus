/**
 * TV Mode setup / waiting dialog.
 *
 * Mounted once from `App` so it survives the lobby -> game screen change. It is
 * only visible while a TV session exists and that session is at the setup or
 * waiting screen; while watching, the compact `TvStatusBar` carries the
 * controls and the board stays unobstructed.
 */
import { useEffect, useMemo, useSyncExternalStore } from 'react'
import Button from '../../ui/Button'
import ChipButton from '../../ui/ChipButton'
import DialogShell from '../../ui/DialogShell'
import Field from '../../ui/Field'
import Icon from '../../ui/Icon'
import { useLobby, useStore } from '../../state/store'
import { useTranslation } from '../../i18n'
import { gameTypeLabel } from '../CreateTable/constants'
import { Switch } from '../../ui/Toggle'
import {
  tvClose,
  tvLoosenCriteria,
  tvOpenGames,
  tvOpenReplays,
  tvSetCriteria,
  tvSetReplayFiller,
  tvShowSetup,
} from './controller'
import { replayFillerEnabled } from './contract'
import type { TvCriteria, TvPopulation, TvWatchUnit } from './contract'
import TvTournamentPanel from './TvTournamentPanel'
import './TvModeDialog.css'

const POPULATION_LABEL: Record<TvPopulation, 'population_all' | 'population_humans' | 'population_bots'> = {
  all: 'population_all',
  humans: 'population_humans',
  bots: 'population_bots',
}

const WATCH_UNIT_LABEL: Record<TvWatchUnit, 'watch_by_game' | 'watch_by_match'> = {
  game: 'watch_by_game',
  match: 'watch_by_match',
}

const ELO_PRESETS = [1400, 1600, 1800]
const TIME_LIMIT_PRESETS = [30 * 60, 50 * 60, 90 * 60]

/**
 * "Tournament directory" is opened from two places (the setup button and the
 * status bar's Follow event), so the request lives beside the dialog rather
 * than inside either component's local state. It is deliberately ephemeral:
 * leaving the setup/waiting screens or TV Mode closes it again.
 */
let directoryRequested = false
const directoryListeners = new Set<() => void>()

function emitDirectory() {
  for (const listener of directoryListeners) listener()
}

/** Ask the (single) TV dialog to show the tournament directory. */
export function openTvTournamentDirectory(): void {
  if (directoryRequested) return
  directoryRequested = true
  emitDirectory()
}

function closeTvTournamentDirectory(): void {
  if (!directoryRequested) return
  directoryRequested = false
  emitDirectory()
}

function subscribeDirectory(listener: () => void): () => void {
  directoryListeners.add(listener)
  return () => {
    directoryListeners.delete(listener)
  }
}

function useTvTournamentDirectory(): boolean {
  return useSyncExternalStore(subscribeDirectory, () => directoryRequested)
}

function BroadBadge() {
  const { t } = useTranslation()
  return (
    <span className="tv-broad-badge" data-testid="tv-broad-badge">
      <Icon name="zap" size={11} />
      {t('tv', 'status_broad')}
    </span>
  )
}

export default function TvModeDialog() {
  const { t } = useTranslation()
  const tv = useStore((s) => s.tv)
  const capabilities = useStore((s) => s.capabilities)
  const lobby = useLobby()
  const directoryOpen = useTvTournamentDirectory()
  const replaySupported = capabilities?.llm === true

  const formats = useMemo(() => {
    const values = new Set<string>()
    for (const table of lobby?.tables ?? []) {
      if (table.gameType) values.add(table.gameType)
    }
    if (tv?.criteria.format) values.add(tv.criteria.format)
    return [...values].sort((a, b) => a.localeCompare(b))
  }, [lobby?.tables, tv?.criteria.format])

  const dialogKind =
    tv?.kind === 'setup'
    || tv?.kind === 'waiting'
    || tv?.kind === 'eliminated'
    || tv?.kind === 'tournament-complete'
      ? tv.kind
      : null

  // The directory is a setup/waiting surface: close it as soon as the session
  // starts watching, exits, or the viewer changes to another screen. A Follow
  // event request calls tvShowSetup() and then opens it in the same tick, so
  // it is preserved by the 'setup' branch.
  useEffect(() => {
    if (dialogKind === null) closeTvTournamentDirectory()
  }, [dialogKind])

  if (!tv || !dialogKind) return null

  // Terminal tournament prompts must be reachable: the panel owns their
  // content, but it needs a dialog shell because the status bar is hidden in
  // these states.
  if (dialogKind === 'eliminated' || dialogKind === 'tournament-complete') {
    return (
      <DialogShell
        labelledBy="tv-terminal-title"
        titleId="tv-terminal-title"
        testId="tv-dialog"
        size="md"
        ornate
        kickerIcon="trophy"
        kickerLabel={t('tv', 'title')}
        legacyPanelClass="tv-dialog"
        title={dialogKind === 'eliminated' ? t('tv', 'eliminated_title', {
          name: tv.eliminated?.playerName ?? '',
        }) : t('tv', 'tournament_complete')}
        onClose={tvClose}
      >
        <TvTournamentPanel />
      </DialogShell>
    )
  }

  if (dialogKind === 'waiting') {
    const noReplays = tv.waiting === 'no-replays'
    const replayUnavailable = tv.waiting === 'replay-unavailable'
    const noGames = tv.waiting === 'no-games' || replayUnavailable
    const title = noReplays
      ? t('tv', 'no_replays')
      : replayUnavailable
        ? t('tv', 'replays_unavailable')
        : noGames
          ? t('tv', 'no_games')
          : t('tv', 'waiting_for_game')
    const message = noReplays
      ? t('tv', 'no_replays_hint')
      : replayUnavailable
        ? t('tv', 'replays_unavailable_hint')
        : noGames
          ? t('tv', 'no_games_hint')
          : t('tv', 'waiting_for_game_hint')
    const waitingTestId = noReplays
      ? 'tv-no-replays'
      : replayUnavailable
        ? 'tv-replay-unavailable'
        : noGames
          ? 'tv-no-games'
          : 'tv-waiting'

    return (
      <DialogShell
        labelledBy="tv-dialog-title"
        titleId="tv-dialog-title"
        testId="tv-dialog"
        size="md"
        ornate
        kickerIcon="eye"
        kickerLabel={t('tv', 'title')}
        legacyPanelClass="tv-dialog"
        title={title}
        message={message}
        onClose={tvClose}
        actions={
          <>
            <Button variant="subtle" onClick={tvShowSetup} data-testid="tv-waiting-change-filters">
              {t('tv', 'change_filters')}
            </Button>
            {noGames && (
              <Button variant="primary" icon="zap" onClick={tvLoosenCriteria} data-testid="tv-loosen">
                {t('tv', 'loosen_criteria')}
              </Button>
            )}
            {(noReplays || replayUnavailable) && (
              <Button variant="primary" icon="history" onClick={tvOpenReplays} data-testid="tv-retry-replays">
                {t('tv', 'retry_replays')}
              </Button>
            )}
          </>
        }
      >
        <div
          className={`tv-waiting${noGames ? ' is-no-games' : ''}`}
          data-testid={waitingTestId}
        >
          {tv.broad && <BroadBadge />}
          <div className="tv-waiting-state" role="status" aria-live="polite">
            <span className="tv-waiting-pulse" aria-hidden="true" />
            <span className="tv-waiting-state-label">{title}</span>
          </div>
          {tv.tournament != null && <p className="tv-waiting-scope">{t('tv', 'status_following_event', { name: tv.tournament.name })}</p>}
        </div>
        {(tv.tournament != null || directoryOpen) && (
          <section className="tv-dir" aria-label={t('tv', 'tournament_directory')}>
            <h3 className="tv-dir-title">{t('tv', 'tournament_directory')}</h3>
            <TvTournamentPanel />
          </section>
        )}
      </DialogShell>
    )
  }

  const criteria = tv.criteria
  const update = (patch: Partial<TvCriteria>) => tvSetCriteria({ ...criteria, ...patch })

  const eloValue = criteria.minElo == null ? '' : String(criteria.minElo)
  const extraElo = criteria.minElo != null && !ELO_PRESETS.includes(criteria.minElo) ? criteria.minElo : null
  const limitValue = criteria.maxTimeLimitSeconds == null ? '' : String(criteria.maxTimeLimitSeconds)
  const extraLimit =
    criteria.maxTimeLimitSeconds != null && !TIME_LIMIT_PRESETS.includes(criteria.maxTimeLimitSeconds)
      ? criteria.maxTimeLimitSeconds
      : null

  return (
    <DialogShell
      labelledBy="tv-dialog-title"
      titleId="tv-dialog-title"
      testId="tv-dialog"
      size="lg"
      ornate
      kickerIcon="eye"
      kickerLabel={t('tv', 'title')}
      legacyPanelClass="tv-dialog"
      title={t('tv', 'setup_title')}
      message={t('tv', 'subtitle')}
      onClose={tvClose}
    >
      <div className="tv-setup" data-testid="tv-setup">
        {tv.broad && <BroadBadge />}

        <div className="tv-setup-criteria">
          <Field label={t('tv', 'criteria_format')}>
            <select
              data-testid="tv-format"
              value={criteria.format ?? ''}
              onChange={(e) => update({ format: e.target.value === '' ? null : e.target.value })}
            >
              <option value="">{t('tv', 'any_format')}</option>
              {formats.map((format) => (
                <option key={format} value={format}>{gameTypeLabel(format, t)}</option>
              ))}
            </select>
          </Field>

          <Field label={t('tv', 'population')} group>
            <div className="tv-seg">
              {(Object.keys(POPULATION_LABEL) as TvPopulation[]).map((population) => (
                <ChipButton
                  key={population}
                  active={criteria.population === population}
                  onClick={() => update({ population })}
                  data-testid={`tv-population-${population}`}
                >
                  {t('tv', POPULATION_LABEL[population])}
                </ChipButton>
              ))}
            </div>
          </Field>

          <Field label={t('tv', 'min_elo')}>
            <select
              data-testid="tv-min-elo"
              value={eloValue}
              onChange={(e) => update({ minElo: e.target.value === '' ? null : Number(e.target.value) })}
            >
              <option value="">{t('tv', 'any_elo')}</option>
              {ELO_PRESETS.map((elo) => (
                <option key={elo} value={elo}>{elo}</option>
              ))}
              {extraElo != null && <option value={extraElo}>{extraElo}</option>}
            </select>
          </Field>

          <Field label={t('tv', 'time_limit')}>
            <select
              data-testid="tv-time-limit"
              value={limitValue}
              onChange={(e) =>
                update({ maxTimeLimitSeconds: e.target.value === '' ? null : Number(e.target.value) })
              }
            >
              <option value="">{t('tv', 'any_time_limit')}</option>
              {TIME_LIMIT_PRESETS.map((seconds) => (
                <option key={seconds} value={seconds}>{`${Math.round(seconds / 60)}′`}</option>
              ))}
              {extraLimit != null && <option value={extraLimit}>{`${Math.round(extraLimit / 60)}′`}</option>}
            </select>
          </Field>

          <Field label={t('tv', 'watch_by')} group>
            <div className="tv-seg">
              {(Object.keys(WATCH_UNIT_LABEL) as TvWatchUnit[]).map((unit) => (
                <ChipButton
                  key={unit}
                  active={criteria.watchUnit === unit}
                  onClick={() => update({ watchUnit: unit })}
                  data-testid={`tv-watch-unit-${unit}`}
                >
                  {t('tv', WATCH_UNIT_LABEL[unit])}
                </ChipButton>
              ))}
            </div>
          </Field>

          {replaySupported && (
            <Field label={t('tv', 'replay_filler')} hint={t('tv', 'replay_filler_hint')}>
              <Switch
                checked={replayFillerEnabled(tv)}
                onChange={tvSetReplayFiller}
                aria-label={t('tv', 'replay_filler')}
                data-testid="tv-replay-filler"
              />
            </Field>
          )}
        </div>

        <div className="tv-channels">
          <Button
            variant="subtle"
            block
            className="tv-channel"
            data-testid="tv-open-games"
            onClick={() => {
              tvOpenGames()
              closeTvTournamentDirectory()
            }}
          >
            <span className="tv-channel-icon" aria-hidden="true"><Icon name="play" size={16} /></span>
            <span className="tv-channel-text">
              <span className="tv-channel-title">{t('tv', 'open_games')}</span>
              <span className="tv-channel-hint">{t('tv', 'open_games_hint')}</span>
            </span>
            <span className="tv-channel-go" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
          </Button>

          {replaySupported && (
            <Button
              variant="subtle"
              block
              className="tv-channel"
              data-testid="tv-open-replays"
              onClick={() => {
                tvOpenReplays()
                closeTvTournamentDirectory()
              }}
            >
              <span className="tv-channel-icon" aria-hidden="true"><Icon name="history" size={16} /></span>
              <span className="tv-channel-text">
                <span className="tv-channel-title">{t('tv', 'channel_replays')}</span>
                <span className="tv-channel-hint">{t('tv', 'channel_replays_hint')}</span>
              </span>
              <span className="tv-channel-go" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
            </Button>
          )}

          <Button
            variant="subtle"
            block
            className="tv-channel"
            data-testid="tv-open-directory"
            aria-expanded={directoryOpen || tv.tournament != null}
            onClick={openTvTournamentDirectory}
          >
            <span className="tv-channel-icon" aria-hidden="true"><Icon name="trophy" size={16} /></span>
            <span className="tv-channel-text">
              <span className="tv-channel-title">{t('tv', 'tournament_directory')}</span>
              <span className="tv-channel-hint">{t('tv', 'tournaments_hint')}</span>
            </span>
            <span className="tv-channel-go" aria-hidden="true"><Icon name="chevronRight" size={15} /></span>
          </Button>
        </div>

        {(tv.tournament != null || directoryOpen) && (
          <section className="tv-dir" aria-label={t('tv', 'tournament_directory')}>
            <h3 className="tv-dir-title">{t('tv', 'tournament_directory')}</h3>
            <TvTournamentPanel />
          </section>
        )}
      </div>
    </DialogShell>
  )
}
