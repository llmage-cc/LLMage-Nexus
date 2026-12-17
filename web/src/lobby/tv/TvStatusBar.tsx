/**
 * Compact TV Mode status and control bar.
 *
 * Shown while watching (including the held result screen and a pending
 * countdown). It is a top strip in the screen flow, like the replay controls,
 * so it never floats over or covers the board.
 */
import Button from '../../ui/Button'
import Icon from '../../ui/Icon'
import { Switch } from '../../ui/Toggle'
import { useStore } from '../../state/store'
import { useTranslation } from '../../i18n'
import {
  tvClose,
  tvNext,
  tvPrevious,
  tvSeekReplay,
  tvSetAutoAdvance,
  tvShowSetup,
  tvToggleReplayPlayback,
} from './controller'
import { isReplayCandidate, tvChannelOf } from './contract'
import { openTvTournamentDirectory } from './TvModeDialog'
import './TvStatusBar.css'

export default function TvStatusBar() {
  const { t } = useTranslation()
  const tv = useStore((s) => s.tv)
  const replay = useStore((s) => s.replay)
  const capabilities = useStore((s) => s.capabilities)

  if (!tv) return null
  if (tv.kind !== 'watching' && tv.kind !== 'held' && tv.kind !== 'countdown') return null

  const current = tv.current ?? tv.held?.candidate ?? null
  const replayCurrent = isReplayCandidate(current)
  const replayChannel = tvChannelOf(tv) === 'replay'
  const replayPlaying = replayCurrent && tv.current != null && replay?.gameId === tv.current.gameId
    ? replay.playing
    : false
  // The position timeline belongs to the replay the board is actually showing:
  // only while it is the watched game (a held/countdown screen has already left
  // playback) and only when the server advertises the seek verb.
  const timeline = replayCurrent && tv.kind === 'watching' && tv.current != null
    && replay != null && replay.gameId === tv.current.gameId
    && capabilities?.replayScrubber === true
    ? replay
    : null
  const timelineLast = timeline != null && timeline.stateCount > 0 ? timeline.stateCount - 1 : 0
  const timelineValue = Math.min(Math.max(timeline?.stateIndex ?? 0, 0), timelineLast)
  const timelineDisabled = timeline == null || timeline.frame == null || timeline.stateCount <= 0
  const canPrevious = tv.history.length > 0
  const tournament = tv.tournament
  const playerName = tournament?.follow === 'player'
    ? tv.tournamentView?.players.find((p) => p.playerId === tournament.playerId)?.name
    : undefined
  const followText = tournament == null
    ? null
    : tournament.follow === 'leader'
    ? t('tv', 'status_following_leader')
    : tournament.follow === 'player' && playerName
    ? t('tv', 'status_following_player', { name: playerName })
    : t('tv', 'status_following_event', { name: tournament.name })

  return (
    <div className="tv-status-layer">
      <div
        className={`tv-status${tv.broad ? ' is-broad' : ''}`}
        role="region"
        aria-label={t('tv', 'title')}
        data-testid="tv-status"
      >
        <span className="tv-status-brand">
          <Icon name="eye" size={13} />
          <span className="tv-status-brand-text">{t('tv', 'title')}</span>
        </span>

        <span
          className={`tv-status-chip${tv.broad ? ' is-broad' : ''}`}
          data-testid={replayCurrent ? 'tv-replay-badge' : tv.broad ? 'tv-broad-badge' : 'tv-strict-badge'}
        >
          {replayCurrent
            ? replayChannel
              ? t('tv', 'status_replay')
              : t('tv', 'status_replay_filler')
            : tv.broad
              ? t('tv', 'status_broad')
              : t('tv', 'status_strict')}
        </span>

        {followText && (
          <span className="tv-status-follow" title={followText}>{followText}</span>
        )}

        <span className="tv-status-auto">
          <span className="tv-status-auto-label">{t('tv', 'auto_advance')}</span>
          <Switch
            checked={tv.autoAdvance}
            onChange={tvSetAutoAdvance}
            aria-label={t('tv', 'auto_advance')}
            title={tv.autoAdvance ? t('tv', 'status_auto_on') : t('tv', 'status_auto_off')}
            data-testid="tv-auto-advance"
          />
        </span>

        <span className="tv-status-sep" aria-hidden="true" />

        <span className="tv-status-actions">
          {replayCurrent && tv.current != null && tv.kind === 'watching' && (
            <Button
              variant="subtle"
              size="sm"
              icon={replayPlaying ? 'pause' : 'play'}
              title={replayPlaying ? t('tv', 'pause_replay') : t('tv', 'resume_replay')}
              aria-label={replayPlaying ? t('tv', 'pause_replay') : t('tv', 'resume_replay')}
              onClick={tvToggleReplayPlayback}
              data-testid="tv-replay-toggle"
            >
              <span className="tv-status-btn-label">
                {replayPlaying ? t('tv', 'pause_replay') : t('tv', 'resume_replay')}
              </span>
            </Button>
          )}
          <Button
            variant="subtle"
            size="sm"
            icon="chevronLeft"
            disabled={!canPrevious}
            title={canPrevious
              ? replayCurrent ? t('tv', 'previous_replay') : t('tv', 'previous_game')
              : t('tv', 'previous_unavailable')}
            aria-label={replayCurrent ? t('tv', 'previous_replay') : t('tv', 'previous_game')}
            onClick={tvPrevious}
            data-testid="tv-previous"
          >
            <span className="tv-status-btn-label">
              {replayCurrent ? t('tv', 'previous_replay') : t('tv', 'previous_game')}
            </span>
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon="chevronRight"
            title={replayCurrent ? t('tv', 'next_replay') : t('tv', 'next_game')}
            onClick={tvNext}
            data-testid="tv-next"
          >
            <span className="tv-status-btn-label">
              {replayCurrent ? t('tv', 'next_replay') : t('tv', 'next_game')}
            </span>
          </Button>
          <Button
            variant="subtle"
            size="sm"
            icon="filter"
            title={t('tv', 'change_filters')}
            onClick={tvShowSetup}
            data-testid="tv-change-filters"
          >
            <span className="tv-status-btn-label">{t('tv', 'change_filters')}</span>
          </Button>
          {!replayChannel && (
            <Button
              variant="subtle"
              size="sm"
              icon="trophy"
              title={t('tv', 'follow_event')}
              onClick={() => {
                tvShowSetup()
                openTvTournamentDirectory()
              }}
              data-testid="tv-follow-event"
            >
              <span className="tv-status-btn-label">{t('tv', 'follow_event')}</span>
            </Button>
          )}
          <Button
            variant="subtle"
            size="sm"
            icon="logout"
            title={t('tv', 'exit')}
            aria-label={t('tv', 'exit')}
            onClick={tvClose}
            data-testid="tv-exit"
          >
            <span className="tv-status-btn-label">{t('tv', 'exit')}</span>
          </Button>
        </span>

        {timeline != null && (
          <div className="tv-status-timeline" data-testid="tv-replay-timeline-row">
            <input
              type="range"
              className="tv-status-timeline-range"
              min={0}
              max={timelineLast}
              step={1}
              value={timelineValue}
              disabled={timelineDisabled}
              onChange={(e) => tvSeekReplay(Number(e.currentTarget.value))}
              aria-label={t('game', 'replay_position')}
              data-testid="tv-replay-timeline"
            />
            <span className="tv-status-timeline-label" data-testid="tv-replay-timeline-label">
              {timeline.stateCount > 0
                ? t('game', 'replay_position_label', {
                    current: String(timelineValue + 1),
                    total: String(timeline.stateCount),
                  })
                : t('game', 'replay_frame', { frame: String(timeline.frameCount) })}
            </span>
          </div>
        )}
      </div>
    </div>
  )
}
