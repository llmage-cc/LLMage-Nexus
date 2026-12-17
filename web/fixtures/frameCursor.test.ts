import { describe, expect, it } from 'vitest'
import type { Page } from '@playwright/test'
import { captureFrame, latchGameView, lastGameView, parseFrames, parsedLen, waitFrameAt } from '../e2e/support/frames'

function pageWith(frames: Array<Record<string, unknown> | null>): Page {
  return {
    __frames: frames,
    waitForTimeout: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms)),
  } as unknown as Page
}

interface MyPlayer {
  controlled?: boolean
  isActive?: boolean
  life?: number
}

function myPlayerOf(view: Record<string, unknown> | null): MyPlayer | undefined {
  const players = (view?.players ?? []) as MyPlayer[]
  return players.find((p) => p.controlled)
}

function myView(fields: { turn: number; isActive: boolean; life: number }): Record<string, unknown> {
  return { turn: fields.turn, players: [{ playerId: 'p1', controlled: true, isActive: fields.isActive, life: fields.life }] }
}

/** La forma de CMB-3: el mini-motor del FakeServer publica un estado en UN SOLO
 *  tick (mi turno con la vida aún intacta) y el tick siguiente ya lo pisó. */
function transientThenSuperseded(): Array<Record<string, unknown> | null> {
  const frames: Array<Record<string, unknown> | null> = []
  captureFrame(frames, { method: 'GAME_SELECT', data: { gameView: myView({ turn: 1, isActive: false, life: 20 }) } }, 500)
  captureFrame(frames, { method: 'GAME_UPDATE', data: { gameView: myView({ turn: 2, isActive: true, life: 20 }) } }, 500)
  captureFrame(frames, { method: 'GAME_UPDATE', data: { gameView: myView({ turn: 2, isActive: false, life: 19 }) } }, 500)
  return frames
}

const isMyNextTurn = (view: Record<string, unknown>): boolean =>
  myPlayerOf(view)?.isActive === true && Number(view.turn ?? 0) > 1

describe('frame cursors survive buffer trimming', () => {
  it('finds a mana ask after a cursor taken before the buffer was trimmed', async () => {
    const frames: Array<Record<string, unknown> | null> = []
    const page = pageWith(frames)
    for (let i = 0; i < 640; i++) captureFrame(frames, { method: 'GAME_UPDATE' }, 500)
    const cursor = parsedLen(page)
    for (let i = 640; i < 700; i++) captureFrame(frames, { method: i === 650 ? 'GAME_PLAY_MANA' : 'GAME_UPDATE' }, 500)
    expect(frames).toHaveLength(500)

    const found = await waitFrameAt(page, (f) => f.method === 'GAME_PLAY_MANA', 'GAME_PLAY_MANA', 1_000, cursor)
    expect(found.frame.method).toBe('GAME_PLAY_MANA')
    expect(found.index).toBe(650)
  })

  it('a cursor at the newest frame does not re-match an earlier frame', async () => {
    const frames: Array<Record<string, unknown> | null> = []
    const page = pageWith(frames)
    captureFrame(frames, { method: 'GAME_PLAY_MANA' }, 500)
    const cursor = parsedLen(page)
    await expect(waitFrameAt(page, (f) => f.method === 'GAME_PLAY_MANA', 'GAME_PLAY_MANA', 300, cursor)).rejects.toThrow()
  })

  it('stamps every captured frame with an increasing sequence number, null frames included', () => {
    const frames: Array<Record<string, unknown> | null> = []
    captureFrame(frames, { method: 'A' }, 500)
    captureFrame(frames, null, 500)
    captureFrame(frames, { method: 'B' }, 500)
    expect(frames[0]).toMatchObject({ __seq: 0 })
    expect(frames[2]).toMatchObject({ __seq: 2 })
    expect(parsedLen(pageWith(frames))).toBe(3)
  })
})

describe('latchGameView reads the frame HISTORY, not the newest frame', () => {
  // CMB-3: el sondeo por `lastGameView` leía el frame POSTERIOR al estado
  // transitorio (6,8 s por vuelta con la lane cargada) y la aserción se perdía
  // teniéndola en el buffer. El latch existe para que eso no vuelva a pasar.
  it('latches a view that the newest frame has already superseded', async () => {
    const frames = transientThenSuperseded()
    const page = pageWith(frames)

    // el sondeo por el ÚLTIMO gameView ya no ve el estado transitorio…
    expect(myPlayerOf(lastGameView(parseFrames(frames)))?.isActive).toBe(false)
    expect(myPlayerOf(lastGameView(parseFrames(frames)))?.life).toBe(19)

    // …y el latch sobre el historial sí lo devuelve
    const latched = await latchGameView(page, isMyNextTurn, { timeoutMs: 200 })
    expect(latched).toEqual(myView({ turn: 2, isActive: true, life: 20 }))
  })

  it('a cursor keeps the latch on the views captured after it', async () => {
    const frames = transientThenSuperseded()
    const page = pageWith(frames)
    const cursor = parsedLen(page)

    await expect(latchGameView(page, isMyNextTurn, { cursor, timeoutMs: 100 })).resolves.toBeNull()

    captureFrame(frames, { method: 'GAME_UPDATE', data: { gameView: myView({ turn: 3, isActive: true, life: 19 }) } }, 500)
    const fresh = await latchGameView(page, isMyNextTurn, { cursor, timeoutMs: 100 })
    expect(fresh?.turn).toBe(3)
  })
})
