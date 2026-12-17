import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { GameView } from '../net/types'
import { useTranslation } from '../i18n'
import Icon from '../ui/Icon'
import Button from '../ui/Button'
import { formatTimer, isUnlimitedTime, useTickingTimer } from '../utils/timer'
import { isBlockingModal, useStore } from '../state/store'
import { isDamageStep, STEPS } from './phaseSteps'
import PhaseDial from './PhaseDial'
import './TurnPill.css'

interface TurnPillProps {
  game: GameView | null
  step: string
  open: boolean
  onToggle: () => void
  mine?: boolean
  /** Watch-only views (replay, spectator): the pill is information, not a
   *  control. It is not a button and a tap never opens the dial or a stop. */
  infoOnly?: boolean
}

/** The collapsed turn-and-phase pill. One button with the current step, the
 *  active player's name and that player's clock; a tap opens the full dial.
 *  Phone only (mounted by PhonePhaseChrome). */
export default function TurnPill({ game, step, open, onToggle, mine = false, infoOnly = false }: TurnPillProps) {
  const { t } = useTranslation()
  const players = game?.players ?? []
  const active =
    players.find((p) => (game?.activePlayerId ? p.playerId === game.activePlayerId : p.isActive)) ??
    players.find((p) => p.name === game?.activePlayerName)
  const def = STEPS.find((s) => s.key === step)
  const stepLabel = isDamageStep(step) ? t('game', 'combat_damage_title') : def ? t('game', def.nameKey) : ''
  const name = active?.name ?? game?.activePlayerName ?? ''
  // The clock of the active player, not of whoever holds priority: rule 1 asks
  // for the clock of the player whose turn it is. It ticks only while that
  // player is the one the server is waiting on.
  const serverSecs = active?.priorityTimeLeftSecs ?? 0
  const secondsLeft = useTickingTimer(serverSecs, !!active?.hasPriority)
  const hasClock = !!active && !isUnlimitedTime(serverSecs) && (serverSecs > 0 || !!active.timerActive)
  // Watching is never "your turn": a replay frame can still carry the
  // recorder's controlled seat, but no seat is "you" to a viewer (rule 4).
  const yourTurn = !infoOnly && !!active?.controlled
  const clock = hasClock ? formatTimer(secondsLeft) : null
  const label = [stepLabel, name, clock].filter(Boolean).join(', ')
  const content = (
    <>
      <span className="turn-pill-step" data-testid="turn-pill-step">{stepLabel}</span>
      <span className="turn-pill-name" data-testid="turn-pill-name">{name}</span>
      {clock && (
        <span className="turn-pill-clock" data-testid="turn-pill-clock">
          <Icon name="timer" size={11} />
          {clock}
        </span>
      )}
    </>
  )

  // Watching (replay or spectator full board): the same pill, but it is a
  // label, not a button. A tap must not open the dial, and there are no stop
  // controls to reach from here.
  if (infoOnly) {
    return (
      <div
        className={`turn-pill turn-pill--info${yourTurn ? ' is-your-turn' : ''}`}
        data-testid="turn-pill"
        data-info-only="true"
        aria-label={label}
        title={label}
      >
        {content}
      </div>
    )
  }

  return (
    <Button
      variant="ghost"
      className={`turn-pill${yourTurn ? ' is-your-turn' : ''}${mine ? ' is-mine' : ''}${open ? ' is-open' : ''}`}
      data-testid="turn-pill"
      aria-expanded={open}
      aria-label={label}
      title={label}
      onClick={onToggle}
    >
      {content}
    </Button>
  )
}

interface PhonePhaseChromeProps {
  game: GameView | null
  step: string
  /** The slim action bar (rule 2), or null while the bar is hidden. */
  bar?: ReactNode
  mine?: boolean
  /** Replay or spectator full board: information only. No dial and no stop
   *  controls, because stops mean nothing to a viewer. */
  infoOnly?: boolean
}

/** The phone's phase chrome: collapsed pill, the dial it opens over the
 *  board, and the action bar. Tapping the pill again or anywhere outside the
 *  dial closes it (no right-click and no long-press on a phone). Watching
 *  views mount the pill with `infoOnly`: it never opens anything. */
export function PhonePhaseChrome({ game, step, bar = null, mine = false, infoOnly = false }: PhonePhaseChromeProps) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  // A blocking dialog owns the screen: the pill and the bar keep their place
  // above the seat bars, but they must not take taps meant for the dialog.
  const modalOpen = useStore(isBlockingModal)

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false)
    }
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('keydown', handleKeyDown)
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('keydown', handleKeyDown)
    }
  }, [open])

  // Before the game starts there is no step to show and no dial to open; the
  // mulligan/waiting notice in the bar is the only chrome (decision 9).
  const inGame = !!game && (!!game.step || !!game.phase)
  if (!inGame && !bar) return null

  return (
    <div className={`phone-phase-chrome${infoOnly ? ' phone-phase-chrome--info' : ''}`} ref={rootRef} inert={modalOpen}>
      {inGame && (
        <TurnPill
          game={game}
          step={step}
          open={open}
          onToggle={() => setOpen((prev) => !prev)}
          mine={mine}
          infoOnly={infoOnly}
        />
      )}
      {!infoOnly && open && (
        <div className="phone-phase-dial" data-testid="phone-dial-overlay">
          <PhaseDial step={step} action={null} mine={mine} />
        </div>
      )}
      {bar}
    </div>
  )
}
