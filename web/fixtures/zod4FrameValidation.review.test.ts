import * as fs from 'node:fs'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { eventSchema, gameEventSchema, gameViewFromAndValidate, validateGameView, validateMessage } from './schema'
import { mulliganScenario } from './scenarios/mulligan'
import type { FakeConn } from './fake'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RECORDED_DIR = path.join(__dirname, 'recorded')

class Recorder implements FakeConn {
  readonly id = 1
  emitted: Record<string, unknown>[] = []
  event(method: string, data: unknown, objectId?: string | null): void {
    this.emitted.push({ type: 'event', method, messageId: this.emitted.length + 1, objectId, data })
  }
  broadcast(method: string, data: unknown, objectId?: string | null): void {
    this.event(method, data, objectId)
  }
  ok(): void {}
  fail(): void {}
  lobby(): void {}
  raw(obj: unknown): void {
    this.emitted.push(obj as Record<string, unknown>)
  }
  isOpen(): boolean {
    return true
  }
  close(): void {}
}

type RecordedFile = { gameView?: unknown; views?: unknown[] }

function recordedFrames(): { file: string; index: number; view: unknown }[] {
  const frames: { file: string; index: number; view: unknown }[] = []
  for (const file of fs.readdirSync(RECORDED_DIR).sort()) {
    if (!file.endsWith('.json')) continue
    let raw: RecordedFile
    try {
      raw = JSON.parse(fs.readFileSync(path.join(RECORDED_DIR, file), 'utf8')) as RecordedFile
    } catch {
      continue
    }
    if (raw.gameView) frames.push({ file, index: 0, view: raw.gameView })
    if (Array.isArray(raw.views)) raw.views.forEach((view, index) => frames.push({ file, index, view }))
  }
  return frames
}

function mutateView(): Record<string, unknown> {
  const raw = JSON.parse(fs.readFileSync(path.join(RECORDED_DIR, 'mutate.json'), 'utf8')) as { gameView: Record<string, unknown> }
  return raw.gameView
}

describe('zod 4 frame validation over the recorded corpus', () => {
  it('every recorded GameView survives the proxy envelope validation the socket uses', () => {
    const frames = recordedFrames()
    expect(frames.length).toBeGreaterThanOrEqual(100)
    const bad = frames.filter(({ view }) => {
      const envelope = { type: 'event', method: 'GAME_UPDATE', messageId: 1, objectId: 'recorded', data: { gameView: view } }
      return !validateMessage(envelope).ok
    })
    expect(bad.map((f) => `${f.file}#${f.index}`)).toEqual([])
  })

  it('the recorded wire envelope (learn-raw-target) passes the message validation', () => {
    const raw = JSON.parse(fs.readFileSync(path.join(RECORDED_DIR, 'learn-raw-target.json'), 'utf8')) as Record<string, unknown>
    expect(raw.type).toBe('event')
    const res = validateMessage(raw)
    expect(res.ok, JSON.stringify(res.errors)).toBe(true)
    expect(eventSchema.safeParse(raw).success).toBe(true)
  })
})

describe('zod 4 frame validation: tampering and tolerance', () => {
  it.each(['priorityTime', 'turn', 'activePlayerName', 'priorityPlayerName'])(
    'a recorded frame without %s is rejected and the error names the field',
    (field) => {
      const view = { ...mutateView() }
      delete view[field]
      const res = validateGameView(view)
      expect(res.ok).toBe(false)
      expect(res.errors?.some((error) => error.startsWith(`${field}: `))).toBe(true)
    },
  )

  it('rejects the wrong primitive type for a required field and accepts the nullish ones', () => {
    const view = mutateView()
    expect(validateGameView({ ...view, turn: '4' }).ok).toBe(false)
    expect(validateGameView({ ...view, activePlayerName: null }).ok).toBe(false)
    expect(validateGameView({ ...view, priorityTime: 0, turn: 4, phase: null, step: null, players: null, stack: null, canPlayObjects: null }).ok).toBe(true)
  })

  it('tolerates unknown keys and record-shaped extras, as a non-strict object does', () => {
    const view = mutateView()
    const res = validateGameView({ ...view, __review: { nested: [1, 2, 3] }, anotherExtra: 'x' })
    expect(res.ok, JSON.stringify(res.errors)).toBe(true)
    expect(validateGameView({ ...view, myHand: { extraCard: { name: 'X' } } }).ok).toBe(true)
  })

  it('rejects an array where a string-keyed record or a players array is required', () => {
    const view = mutateView()
    expect(validateGameView({ ...view, myHand: [] }).ok).toBe(false)
    expect(validateGameView({ ...view, players: {} }).ok).toBe(false)
    expect(validateGameView({ ...view, canPlayObjects: null }).ok).toBe(true)
  })

  it('rejects non-finite numbers (stricter than zod 3, unreachable over JSON)', () => {
    const view = mutateView()
    expect(validateGameView({ ...view, priorityTime: Infinity }).ok).toBe(false)
    expect(validateGameView({ ...view, turn: Number.NaN }).ok).toBe(false)
    expect(validateGameView({ ...view, turn: Number.NEGATIVE_INFINITY }).ok).toBe(false)
    expect(validateGameView({ ...view, priorityTime: 2147483647 }).ok).toBe(true)
  })
})

describe('zod 4 message validation: envelopes and error shape', () => {
  it('accepts every documented envelope shape', () => {
    expect(validateMessage({ type: 'connected' }).ok).toBe(true)
    expect(validateMessage({ type: 'connected', message: 'Proxy ready.' }).ok).toBe(true)
    expect(validateMessage({ type: 'info', message: 'hola' }).ok).toBe(true)
    expect(validateMessage({ type: 'result', action: 'connect', requestId: 'r1', ok: true }).ok).toBe(true)
    expect(validateMessage({ type: 'result', action: 'connect', requestId: 7, ok: false, error: 'boom', errorCode: 'E1' }).ok).toBe(true)
    expect(validateMessage({ type: 'event', method: 'GAME_INIT', messageId: 0, objectId: null }).ok).toBe(true)
    expect(validateMessage({ type: 'lobby', tables: [{}], users: { a: {} }, serverMessages: [] }).ok).toBe(true)
    expect(validateMessage({ type: 'serverLink', state: 'restored', reason: 'superseded', attempt: 2, seq: 9 }).ok).toBe(true)
  })

  it('rejects malformed envelopes', () => {
    expect(validateMessage({ type: 'info' }).ok).toBe(false)
    expect(validateMessage({ type: 'result', action: 'x', requestId: null, ok: true }).ok).toBe(false)
    expect(validateMessage({ type: 'event', method: 'GAME_INIT', messageId: '0' }).ok).toBe(false)
    expect(validateMessage({ type: 'event', method: 'GAME_INIT', messageId: 1, objectId: 5 }).ok).toBe(false)
    expect(validateMessage({ type: 'event', method: 5, messageId: 1 }).ok).toBe(false)
    expect(gameEventSchema.safeParse({ method: 'LOBBY_UPDATE' }).success).toBe(false)
    expect(gameEventSchema.safeParse({ method: 'GAME_INIT' }).success).toBe(true)
    expect(validateMessage({ type: 'lobby', tables: {}, users: {}, serverMessages: [] }).ok).toBe(false)
    expect(validateMessage({ type: 'lobby', tables: [], users: [], serverMessages: [] }).ok).toBe(false)
    expect(validateMessage({ type: 'serverLink', state: 'reconnected' }).ok).toBe(false)
    expect(validateMessage({ type: 'serverLink', state: 'lost', reason: 'timeout' }).ok).toBe(false)
    expect(validateMessage('event').ok).toBe(false)
    expect(validateMessage([]).ok).toBe(false)
  })

  it('reports zod 4 issues as "path: message" strings, the shape the callers read', () => {
    const res = validateMessage({ type: 'event', method: 'GAME_INIT' })
    expect(res.ok).toBe(false)
    expect(res.errors?.length).toBeGreaterThan(0)
    for (const error of res.errors ?? []) expect(error).toMatch(/^[^:]+: .+/)
    expect(res.errors?.some((error) => error.startsWith('messageId: '))).toBe(true)

    const noView = gameViewFromAndValidate({ gameView: { phase: 'MAIN' } })
    expect(noView.ok).toBe(false)
    expect(noView.errors?.some((error) => error.startsWith('turn: '))).toBe(true)
    expect(gameViewFromAndValidate({ phase: 'MAIN', myHand: {} }).ok).toBe(false)
    expect(gameViewFromAndValidate(null).errors).toEqual(['data no es un objeto'])
  })
})

describe('zod 4 validation of a fake-server scenario the suite does not validate', () => {
  it('the mulligan scenario emits only envelopes and views the schema accepts', () => {
    const rec = new Recorder()
    const scenario = mulliganScenario()
    scenario.onConnect?.(rec)
    scenario.onAction?.(rec, 'startMatch', {}, 1)
    scenario.onAction?.(rec, 'sendPlayerBoolean', { value: false }, 2)

    expect(rec.emitted.length).toBeGreaterThan(0)
    const methods = rec.emitted.filter((frame) => frame.type === 'event').map((frame) => frame.method)
    expect(methods).toEqual(expect.arrayContaining(['GAME_INIT', 'GAME_ASK']))

    for (const frame of rec.emitted) {
      const res = validateMessage(frame)
      expect(res.ok, `frame ${String(frame.method ?? frame.type)} inválido: ${JSON.stringify(res.errors)}`).toBe(true)
    }

    for (const frame of rec.emitted) {
      const data = frame.data as { gameView?: unknown } | undefined
      if (frame.type !== 'event' || !data || typeof data !== 'object' || !('gameView' in data)) continue
      const res = gameViewFromAndValidate(data)
      expect(res.ok, `${String(frame.method)} inválido: ${JSON.stringify(res.errors)}`).toBe(true)
    }
  })
})
