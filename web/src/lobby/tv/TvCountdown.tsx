/**
 * Five-second automatic-transition countdown.
 *
 * The controller owns the timer that actually switches the watcher; this
 * overlay only renders the remaining time and the viewer's choices. It never
 * issues a watch by itself, so a stale destination cannot be watched from
 * here.
 */
import { useEffect, useState } from 'react'
import Button from '../../ui/Button'
import Icon from '../../ui/Icon'
import { useStore } from '../../state/store'
import { useTranslation } from '../../i18n'
import { TV_COUNTDOWN_MS } from './contract'
import type { TvCountdown as TvCountdownState } from './contract'
import {
  tvCancelTransition,
  tvKeepWatching,
  tvSwitchNow,
} from './controller'
import { gameTypeLabel } from '../CreateTable/constants'
import './TvCountdown.css'

export default function TvCountdown() {
  const tv = useStore((s) => s.tv)
  const countdown = tv?.transition ?? null
  if (!countdown) return null
  // `reason_primary_available` names the followed player, not the destination
  // format: the controller's transition label is a table/format label.
  const followedPlayerId = tv?.tournament?.follow === 'player' ? tv.tournament.playerId : null
  const followedPlayerName = followedPlayerId == null
    ? null
    : tv?.tournamentView?.players.find((player) => player.playerId === followedPlayerId)?.name
      ?? countdown.transition.candidate.seats.find((seat) => seat.playerId === followedPlayerId)?.name
      ?? null
  // Keyed so every new countdown mounts its own clock: a recycled state value
  // would show the previous transition's remaining time for one paint.
  return (
    <TvCountdownCard
      key={`${countdown.generation}:${countdown.deadline}`}
      countdown={countdown}
      followedPlayerName={followedPlayerName}
    />
  )
}

function TvCountdownCard({
  countdown,
  followedPlayerName,
}: {
  countdown: TvCountdownState
  followedPlayerName: string | null
}) {
  const { t } = useTranslation()
  const transition = countdown.transition
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250)
    return () => window.clearInterval(timer)
  }, [countdown])

  const remainingMs = countdown.deadline - now
  const seconds = Math.max(0, Math.ceil(remainingMs / 1000))
  const progress = Math.max(0, Math.min(1, remainingMs / TV_COUNTDOWN_MS))

  const reason = (() => {
    switch (transition.reason) {
      case 'game-end':
        return t('tv', 'reason_game_end')
      case 'match-end':
        return t('tv', 'reason_match_end')
      case 'new-strict-game':
        return t('tv', 'reason_new_strict')
      case 'primary-available':
        return t('tv', 'reason_primary_available', { name: followedPlayerName ?? transition.label })
      case 'leader-change':
        return t('tv', 'reason_leader_change')
      case 'waiting-game':
        return t('tv', 'reason_waiting_game')
      case 'replay-end':
        return t('tv', 'reason_replay_end')
      case 'replay-filler':
        return t('tv', 'reason_replay_filler')
    }
  })()

  return (
    <div className="tv-countdown-layer" data-testid="tv-countdown">
      <section
        className="tv-countdown"
        role="dialog"
        aria-modal="false"
        aria-labelledby="tv-countdown-title"
        aria-describedby="tv-countdown-reason"
      >
        <span className="tv-countdown-icon" aria-hidden="true">
          <Icon name="hourglass" size={18} />
        </span>

        <div className="tv-countdown-body">
          <p
            id="tv-countdown-title"
            className="tv-countdown-title"
            aria-live="assertive"
            aria-atomic="true"
          >
            {t('tv', 'countdown_title', { n: seconds })}
          </p>
          <p id="tv-countdown-reason" className="tv-countdown-reason">{reason}</p>
          {transition.label && (
            <p className="tv-countdown-dest">
              {transition.candidate.format && (
                <span className="tv-countdown-format">{gameTypeLabel(transition.candidate.format, t)}</span>
              )}
              <span className="tv-countdown-dest-name">{transition.label}</span>
            </p>
          )}
        </div>

        <div className="tv-countdown-actions">
          <Button
            variant="primary"
            size="sm"
            icon="play"
            onClick={tvSwitchNow}
            data-testid="tv-countdown-switch"
          >
            {t('tv', 'switch_now')}
          </Button>
          {transition.keepWatchingAvailable && (
            <Button
              variant="secondary"
              size="sm"
              icon="eye"
              onClick={tvKeepWatching}
              data-testid="tv-countdown-keep"
            >
              {t('tv', 'keep_watching')}
            </Button>
          )}
          <Button
            variant="subtle"
            size="sm"
            onClick={tvCancelTransition}
            data-testid="tv-countdown-cancel"
          >
            {t('tv', 'cancel_stay')}
          </Button>
        </div>

        <span className="tv-countdown-progress" aria-hidden="true">
          <span
            className="tv-countdown-progress-fill"
            style={{ width: `${progress * 100}%` }}
          />
        </span>
      </section>
    </div>
  )
}
