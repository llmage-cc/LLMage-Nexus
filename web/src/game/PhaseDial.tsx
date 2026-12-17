import { useState, type CSSProperties, type ReactNode } from 'react'
import { useTranslation } from '../i18n'
import { useNarrowScreen } from './useNarrowScreen'
import IconButton from '../ui/IconButton'
import ChipButton from '../ui/ChipButton'
import { DIAL_PHASES, activeDialIndex, usePhaseStopToggles } from './phaseSteps'
import './PhaseDial.css'

/** Phone only: which side's stop the next pip tap sets. */
export type StopScope = 'you' | 'opponent'

export const DIAL_CORE = 164
const CORE_RING = 5
const PIP = 38
const PIP_REACH = 23
const PIP_GAP = 18
const PHONE_CORE = 126
const PHONE_PIP = 30
const PHONE_PIP_GAP = 12
const RADIUS = DIAL_CORE / 2 + CORE_RING + PIP / 2 + PIP_GAP
const ARC_START = 192
const ARC_END = 348

function pipAngle(index: number, count: number): number {
  return ((ARC_START + ((ARC_END - ARC_START) * index) / Math.max(1, count - 1)) * Math.PI) / 180
}

const PIP_ANGLES = DIAL_PHASES.map((_, i) => pipAngle(i, DIAL_PHASES.length))
const CENTER_X = Math.ceil(RADIUS * Math.max(...PIP_ANGLES.map((a) => Math.abs(Math.cos(a)))) + PIP_REACH)
const CENTER_Y = Math.ceil(RADIUS * Math.max(...PIP_ANGLES.map((a) => -Math.sin(a))) + PIP_REACH)
const WIDTH = CENTER_X * 2
const HEIGHT = CENTER_Y + DIAL_CORE / 2 + CORE_RING

export function dialPipPoint(index: number, count: number): { x: number; y: number } {
  const angle = pipAngle(index, count)
  return { x: CENTER_X + RADIUS * Math.cos(angle), y: CENTER_Y + RADIUS * Math.sin(angle) }
}

/** The dial at phone width: the same pips (still bigger than the 28 px touch
 *  target) on a shorter radius, so the floating chrome does not eat the whole
 *  battlefield. */
function phoneDialGeometry() {
  const radius = PHONE_CORE / 2 + CORE_RING + PHONE_PIP / 2 + PHONE_PIP_GAP
  const pipAngles = DIAL_PHASES.map((_, i) => pipAngle(i, DIAL_PHASES.length))
  const centerX = Math.ceil(radius * Math.max(...pipAngles.map((a) => Math.abs(Math.cos(a)))) + 20)
  const centerY = Math.ceil(radius * Math.max(...pipAngles.map((a) => -Math.sin(a))) + 20)
  return { radius, centerX, centerY, width: centerX * 2, height: centerY + PHONE_CORE / 2 + CORE_RING, core: PHONE_CORE, pip: PHONE_PIP }
}

interface PhaseDialProps {
  step: string
  action: ReactNode
  mine?: boolean
}

export default function PhaseDial({ step, action, mine = false }: PhaseDialProps) {
  const { t } = useTranslation()
  const activeIdx = activeDialIndex(step)
  const { phaseStops, toggleStop, toggleOpponentStop } = usePhaseStopToggles()
  const narrow = useNarrowScreen()
  // On a phone the opened dial carries a small "Your turn / Opponent's turn"
  // switch; a pip tap then sets or clears the stop for the selected side.
  // Desktop keeps the click/right-click pair.
  const [stopScope, setStopScope] = useState<StopScope>('you')
  const geo = narrow
    ? phoneDialGeometry()
    : { radius: RADIUS, centerX: CENTER_X, centerY: CENTER_Y, width: WIDTH, height: HEIGHT, core: DIAL_CORE, pip: PIP }
  const core = geo.core
  const pipSize = geo.pip
  const point = (index: number) => {
    const angle = pipAngle(index, DIAL_PHASES.length)
    return { x: geo.centerX + geo.radius * Math.cos(angle), y: geo.centerY + geo.radius * Math.sin(angle) }
  }
  const first = point(0)
  const last = point(DIAL_PHASES.length - 1)
  // Rule 6 (a11y): on a phone a pip tap applies to the scope selected in the
  // switch, so the pip's accessible name must say that scope and whether it
  // already holds a stop — the visible dots alone are not announced.
  const scopeLabel = stopScope === 'you' ? t('game', 'your_turn') : t('game', 'opponent_turn')

  return (
    <div
      className={`phase-dial${mine ? ' is-mine' : ''}${narrow ? ' phase-dial--phone' : ''}`}
      data-testid="phase-dial"
      style={{ '--dial-w': `${geo.width}px`, '--dial-h': `${geo.height}px`, '--dial-cx': `${geo.centerX}px`, '--dial-cy': `${geo.centerY}px`, '--dial-core': `${core}px`, '--dial-pip': `${pipSize}px` } as CSSProperties}
      role="navigation"
      aria-label={t('game', 'phase')}
    >
      <span className="phase-dial-name" data-testid="phase-dial-name" aria-hidden="true">{t('game', DIAL_PHASES[activeIdx].nameKey)}</span>
      {narrow && (
        <div className="phase-dial-scope" data-testid="dial-stop-scope" role="group" aria-label={`${t('game', 'your_turn')} / ${t('game', 'opponent_turn')}`}>
          <ChipButton
            className={`phase-dial-scope-btn${stopScope === 'you' ? ' is-on' : ''}`}
            data-testid="dial-stop-you"
            active={stopScope === 'you'}
            pill
            onClick={() => setStopScope('you')}
          >
            {t('game', 'your_turn')}
          </ChipButton>
          <ChipButton
            className={`phase-dial-scope-btn${stopScope === 'opponent' ? ' is-on' : ''}`}
            data-testid="dial-stop-opponent"
            active={stopScope === 'opponent'}
            pill
            onClick={() => setStopScope('opponent')}
          >
            {t('game', 'opponent_turn')}
          </ChipButton>
        </div>
      )}
      <svg className="phase-dial-arc" viewBox={`0 0 ${geo.width} ${geo.height}`} aria-hidden="true">
        <path d={`M${first.x},${first.y} A${geo.radius},${geo.radius} 0 0 1 ${last.x},${last.y}`} />
      </svg>
      {DIAL_PHASES.map((s, i) => {
        const p = point(i)
        const hasYourStop = s.stopKeys.some((k) => !!phaseStops?.yourTurn?.[k])
        const hasOppStop = s.stopKeys.some((k) => !!phaseStops?.opponentTurn?.[k])
        const scopeStop = stopScope === 'you' ? hasYourStop : hasOppStop
        const stateClass = i < activeIdx ? ' past' : i === activeIdx ? ' active' : ''
        const name = t('game', s.nameKey)
        const onLabel = t('common', 'yes')
        const offLabel = t('common', 'no')
        return (
          <IconButton
            key={s.key}
            label={narrow ? `${name}, ${scopeLabel}, ${t('game', 'phase_stops')} ${scopeStop ? onLabel : offLabel}` : name}
            variant="ghost"
            size="xs"
            round
            className={`phase-dial-pip${stateClass}${hasYourStop || hasOppStop ? ' has-stop' : ''}`}
            style={{ left: p.x, top: p.y }}
            data-testid={`phase-bar-step-${s.key}`}
            data-active={i === activeIdx ? 'true' : undefined}
            title={`${name} (${t('game', 'you')}: ${hasYourStop ? onLabel : offLabel}, ${t('game', 'opponent')}: ${hasOppStop ? onLabel : offLabel})`}
            aria-current={i === activeIdx ? 'step' : undefined}
            onClick={(e) => (narrow && stopScope === 'opponent' ? toggleOpponentStop(s.stopKeys) : toggleStop(s.stopKeys, e))}
            onContextMenu={(e) => {
              e.preventDefault()
              toggleOpponentStop(s.stopKeys)
            }}
          >
            {hasOppStop && <span className="stop-dot stop-dot-opp" />}
            <span className="phase-dial-pip-label">{s.label}</span>
            {hasYourStop && <span className="stop-dot stop-dot-you" />}
          </IconButton>
        )
      })}
      <div className="phase-dial-core">{action}</div>
    </div>
  )
}
