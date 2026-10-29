import type { CardView, PermanentView, CardsView, PlayerView } from '../net/types'
import type { CrossZonePlayable } from './crossZone'
import type { TargetZoneKind } from './targetZones'
import BoardZone from './BoardZone'
import './PlayerZone.css'

export interface PlayerZoneProps {
  player: PlayerView | undefined
  hand?: CardsView
  onCardClick?: (id: string) => void
  onHandCardClick?: (id: string) => void
  onCardHover?: (card: CardView | PermanentView | null, rect?: DOMRect) => void
  targetIds?: Set<string>
  targetZone?: TargetZoneKind | null
  targetZones?: ReadonlySet<TargetZoneKind>
  playableIds?: Set<string>
  combatSelectable?: string[]
  combatMode?: 'attack' | 'block' | null
  combatChosen?: string[]
  attackingIds?: string[]
  blockingIds?: string[]
  crossZonePlayables?: CrossZonePlayable[]
  onPlayCrossZone?: (id: string) => void
  helperEmblems?: Record<string, CardView>
  compactPod?: boolean
  className?: string
  showHand?: boolean
  kindColumns?: boolean
  pileCards?: boolean
  /** Force the own-side rendering (player-zone) even when the seat is not
   *  `controlled` in the frame — a replay viewing perspective. Defaults to the
   *  seat's own `controlled` flag. */
  isControlled?: boolean
}

export default function PlayerZone(props: PlayerZoneProps) {
  return (
    <BoardZone
      {...props}
      position="bottom"
      isControlled={props.isControlled ?? props.player?.controlled ?? true}
    />
  )
}
