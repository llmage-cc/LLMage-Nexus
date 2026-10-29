import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getState } from './state'
import { reset } from './gateway'
import { requestRollback, requestUndo, voteRollback } from './actions'
import { switchLanguage, t } from '../i18n'
import * as cmds from '../net/commands'

vi.mock('../net/commands', () => ({
  setGateway: vi.fn(),
  getGateway: vi.fn(),
  joinGame: vi.fn(),
  getGameChatId: vi.fn().mockResolvedValue(undefined),
  joinChat: vi.fn(),
  sendChatMessage: vi.fn().mockResolvedValue({ ok: true }),
  sendPlayerAction: vi.fn().mockResolvedValue({ ok: true }),
  sendPlayerBoolean: vi.fn(),
  sendPlayerUUID: vi.fn(),
}))

const GAME = 'g-copy'
const refused = { ok: false, error: 'FAILED', errorCode: 'FAILED' } as const

/**
 * A refused rollback/undo/vote used to store the raw proxy text (`Error requesting rollback`,
 * or a bare `FAILED`) and the banner fell through to "Could not create table". Each action now
 * carries its own surface name into `translateError`, so the FAILED arm resolves to its own copy.
 */
describe('in-game action refusals carry their own copy', () => {
  beforeEach(async () => {
    reset()
    vi.clearAllMocks()
    await switchLanguage('es')
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue({ ok: true } as never)
  })

  it('a refused rollback renders the rollback arm, not the create-table fallback', async () => {
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue(refused as never)
    await requestRollback(GAME, 2)
    expect(getState().error).toBe(t('errors.rollback_failed'))
    expect(getState().error).not.toBe(t('errors.create_table_failed'))
  })

  it('a refused rollback vote renders the vote arm', async () => {
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue(refused as never)
    await voteRollback(GAME, true, 'u-bob')
    expect(getState().error).toBe(t('errors.rollback_vote_send_failed'))
    expect(getState().error).not.toBe(t('errors.create_table_failed'))
  })

  it('a refused undo renders the undo arm', async () => {
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue(refused as never)
    await requestUndo(GAME)
    expect(getState().error).toBe(t('errors.undo_failed'))
    expect(getState().error).not.toBe(t('errors.create_table_failed'))
  })

  it('a refusal that carries only the bare FAILED code still resolves to the action copy', async () => {
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue({ ok: false, errorCode: 'FAILED' } as never)
    await requestUndo(GAME)
    expect(getState().error).toBe(t('errors.undo_failed'))
  })

  it('an unmapped refusal keeps the server text verbatim', async () => {
    const detail = 'You can only rollback turns you control'
    vi.mocked(cmds.sendPlayerAction).mockResolvedValue({ ok: false, error: detail } as never)
    await requestUndo(GAME)
    expect(getState().error).toBe(detail)
  })
})
