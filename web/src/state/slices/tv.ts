import type { TvSession } from '../../lobby/tv/contract'

/**
 * TV Mode session slice.
 *
 * Null while TV Mode is closed. Once a session exists it lives in the global
 * store — never in a screen — so a mounted countdown survives lobby/game
 * transitions and a second tab cannot quietly start a competing session
 *.
 */
export interface TvSlice {
  tv: TvSession | null
}

export const initialTv: TvSlice = {
  tv: null,
}
