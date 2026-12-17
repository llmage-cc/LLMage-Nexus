import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import GameEndDialog from './GameEndDialog'
import { watchGame } from '../net/commands'
import { setState, getState } from '../state/state'
import { reset } from '../state/store'
import { makeGameView, makePlayer } from '../__fixtures__/gameViews'
import type { LLMConversationView } from '../net/types'

const MATCH_END_MS = Date.parse('2026-08-29T23:50:00Z')

function makeLlmConv(playerName: string, extra: Partial<LLMConversationView> = {}): LLMConversationView {
  return {
    playerName,
    modelName: 'deepseek-v4.1',
    exchangeCount: 1,
    totalContextChars: 100,
    modelContextWindow: 1000,
    streaming: false,
    streamingStartedAt: 0,
    messages: [{ role: 'assistant', content: 'I cast Lightning Bolt.' }],
    ...extra,
  }
}

vi.mock('../net/commands', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../net/commands')>()
  return {
    ...mod,
    watchGame: vi.fn().mockResolvedValue({ ok: true }),
    sendPlayerAction: vi.fn().mockResolvedValue({ ok: true }),
    quitMatch: vi.fn().mockResolvedValue({ ok: true }),
  }
})

vi.mock('./llmTranscript', () => ({ downloadLlmTranscript: vi.fn(() => true) }))
import { downloadLlmTranscript } from './llmTranscript'

describe('GameEndDialog', () => {
  beforeEach(() => {
    reset()
  })

  afterEach(() => {
    cleanup()
  })

  it('renders nothing when gameEnd is null', () => {
    const { container } = render(<GameEndDialog />)
    expect(container.firstChild).toBeNull()
  })

  it('renders victory dialog for human player who won', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: true,
        gameInfo: 'Hero has won the game',
        matchInfo: 'Hero won the match!',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('¡Victoria!')).toBeDefined()
    expect(screen.getAllByText(/Hero/).length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: /Volver al lobby/i })).toBeDefined()
  })

  it('renders defeat dialog for human player who lost', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: false,
        gameInfo: 'Opponent has won the game',
        matchInfo: 'Opponent won the match!',
        wins: 0,
        loses: 2,
        winsNeeded: 2,
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('Derrota')).toBeDefined()
    expect(screen.getByText(/Marcador: 0–2/i)).toBeDefined()
  })

  it('renders the forfeit title and note when a seated win came from an LLM failure (4 seats)', () => {
    setState({
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true }),
          makePlayer({ playerId: 'p-llm-a', name: 'llm-a', controlled: false }),
          makePlayer({ playerId: 'p-llm-b', name: 'llm-b', controlled: false }),
          makePlayer({ playerId: 'p-llm-c', name: 'llm-c', controlled: false }),
        ],
      }),
      gameEnd: {
        won: true,
        endReason: 'llm_failure',
        gameInfo: 'Hero has won the game',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('Victoria (por abandono)')).toBeDefined()
    expect(screen.getByTestId('end-note').textContent).toMatch(/LLM/)
  })

  it('renders the server-error outcome instead of a victory when the game ended on a technical error', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: true,
        endReason: 'technical_error',
        gameInfo: 'Hero has won the game',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('La partida terminó por un error del servidor')).toBeDefined()
    // The seat the server marked as winning must not read an ordinary Victory.
    expect(screen.queryByText('¡Victoria!')).toBeNull()
    const note = screen.getByTestId('end-note')
    expect(note.getAttribute('data-note')).toBe('end_technical_note')
    expect(note.textContent).toMatch(/abortó esta partida/i)
  })

  it('renders the disconnect outcome instead of a victory when a seat was not restored in time', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: true,
        endReason: 'seat_disconnected',
        gameInfo: 'Hero has won the game',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('La partida terminó por una desconexión')).toBeDefined()
    // The remaining seat must not read an ordinary Victory.
    expect(screen.queryByText('¡Victoria!')).toBeNull()
    const note = screen.getByTestId('end-note')
    expect(note.getAttribute('data-note')).toBe('end_disconnect_note')
    expect(note.textContent).toMatch(/desconectado/i)
  })

  it('shows the cause only for a disconnected seat: no winner badge and no raw won-the-game line', () => {
    setState({
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true }),
          makePlayer({ playerId: 'p-ghost', name: 'Ghost', controlled: false }),
        ],
      }),
      gameEnd: {
        won: true,
        endReason: 'seat_disconnected',
        gameInfo: 'Ghost has won the game',
        matchInfo: 'Ghost won the match!',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    const { container } = render(<GameEndDialog />)
    // The cause is the whole outcome: title plus the one-sentence note.
    expect(screen.getByText('La partida terminó por una desconexión')).toBeDefined()
    expect(screen.getByTestId('end-note').getAttribute('data-note')).toBe('end_disconnect_note')
    // No badge names a winner, and the server's raw result lines are gone.
    expect(container.querySelector('.end-winner-badge')).toBeNull()
    expect(container.querySelector('.end-summary')).toBeNull()
    expect(screen.queryByText(/gana la partida/i)).toBeNull()
    expect(screen.queryByText(/gana el match/i)).toBeNull()
  })

  it('keeps the ordinary victory title when the seat conceded (no forfeit note)', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: true,
        endReason: 'concede',
        gameInfo: 'Hero has won the game',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('¡Victoria!')).toBeDefined()
    expect(screen.queryByTestId('end-note')).toBeNull()
  })

  it('renders spectator notification with winner badge and return to lobby button', () => {
    setState({
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-alice', name: 'Alice', controlled: false }),
          makePlayer({ playerId: 'p-bob', name: 'Bob', controlled: false }),
        ],
      }),
      gameEnd: {
        gameInfo: 'Alice has won the game',
        matchInfo: 'Alice won the match!',
        won: false,
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('Partida finalizada')).toBeDefined()
    expect(screen.getByText('Alice')).toBeDefined()
    expect(screen.queryByText(/Marcador:/i)).toBeNull()

    const btn = screen.getByRole('button', { name: /Volver al lobby/i })
    expect(btn).toBeDefined()
    fireEvent.click(btn)
  })

  it('renders winner badge for the "Player X is the winner" server form', () => {
    setState({
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-a', name: 'qa-vfy-A2', controlled: false }),
          makePlayer({ playerId: 'p-b', name: 'qa-vfy-B2', controlled: false }),
        ],
      }),
      gameEnd: {
        gameInfo: 'Player qa-vfy-B2 is the winner',
        won: false,
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('Partida finalizada')).toBeDefined()
    expect(screen.getByText('qa-vfy-B2')).toBeDefined()
  })

  it('renders the local "you" winner for the "You have won the game" server form', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: true,
        gameInfo: 'You have won the game',
        matchInfo: 'You need one more win to win the match.',
      },
    })

    render(<GameEndDialog />)
    expect(screen.getByText('Tú')).toBeDefined()
    expect(screen.queryByText(/You have/)).toBeNull()
  })

  it('renders nothing when sideboardScreen is active (does not block sideboard)', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: false,
        gameInfo: 'Hero lost the game',
        matchInfo: 'Match continues',
      },
      sideboardScreen: {
        deckName: 'Hero Deck',
        maindeck: [],
        sideboard: [],
        tableId: 't-1',
        parentTableId: null,
        timeLeft: 180,
        limited: false,
      },
    })

    const { container } = render(<GameEndDialog />)
    expect(container.firstChild).toBeNull()
  })

  it('renders close button when match continues and clicking it clears gameEnd', () => {
    setState({
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: false,
        gameInfo: 'Hero lost the game',
        matchInfo: 'Match continues',
      },
    })

    const { getByRole } = render(<GameEndDialog />)
    const closeBtn = getByRole('button', { name: /Cerrar|Close/i })
    expect(closeBtn).toBeDefined()
    fireEvent.click(closeBtn)
  })

  it('offers leaving to the lobby when the match continues (Commander goes on without me)', async () => {
    const { sendPlayerAction, quitMatch } = await import('../net/commands')
    setState({
      phase: 'game',
      gameId: 'g-cont',
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: false,
        gameInfo: 'Hero lost the game',
        matchInfo: 'Match continues',
      },
    })

    render(<GameEndDialog />)
    fireEvent.click(screen.getByRole('button', { name: /Volver al lobby/i }))
    await vi.waitFor(() => expect(getState().phase).toBe('lobby'))
    expect(sendPlayerAction).toHaveBeenCalledWith('CONCEDE', 'g-cont')
    expect(quitMatch).toHaveBeenCalledWith('g-cont')
  })

  it('shows follow button when the table already has a newer game (B.10)', () => {
    setState({
      gameId: 'g-1',
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-alice', name: 'Alice', controlled: false }),
          makePlayer({ playerId: 'p-bob', name: 'Bob', controlled: false }),
        ],
      }),
      gameEnd: {
        gameInfo: 'Alice has won the game',
        matchInfo: 'Alice won the match!',
        won: false,
        matchView: { endTime: MATCH_END_MS },
      },
      lobby: {
        type: 'lobby',
        tables: [{ tableId: 't-1', games: ['g-1', 'g-2'] }],
        users: [],
        serverMessages: [],
      } as unknown as never,
    })

    render(<GameEndDialog />)
    expect(screen.getByText(/La partida cambió/i)).toBeDefined()
    const follow = screen.getByRole('button', { name: /Seguir partida/i })
    expect(follow).toBeDefined()
    fireEvent.click(follow)
    expect(watchGame).toHaveBeenCalledWith('g-2')
  })

  it('hides follow button when the watched game is the only one (B.10)', () => {
    setState({
      gameId: 'g-1',
      game: makeGameView({
        players: [
          makePlayer({ playerId: 'p-alice', name: 'Alice', controlled: false }),
          makePlayer({ playerId: 'p-bob', name: 'Bob', controlled: false }),
        ],
      }),
      gameEnd: {
        gameInfo: 'Alice has won the game',
        matchInfo: 'Alice won the match!',
        won: false,
        matchView: { endTime: MATCH_END_MS },
      },
      lobby: {
        type: 'lobby',
        tables: [{ tableId: 't-1', games: ['g-1'] }],
        users: [],
        serverMessages: [],
      } as unknown as never,
    })

    render(<GameEndDialog />)
    expect(screen.queryByRole('button', { name: /Seguir partida/i })).toBeNull()
    expect(screen.getByRole('button', { name: /Volver al lobby/i })).toBeDefined()
  })

  it('offers a per-seat transcript download for LLM seats, carrying the game id', () => {
    vi.mocked(downloadLlmTranscript).mockClear()
    setState({
      capabilities: { llm: true } as never,
      gameId: 'game-live-1',
      game: makeGameView({
        llmChatPublic: true,
        llmDebug: [makeLlmConv('DeepSeek Bot'), makeLlmConv('GLM Bot')],
      }),
      gameEnd: {
        won: true,
        gameInfo: 'You have won the game',
        matchInfo: 'You won the match!',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    const buttons = screen.getAllByTestId('end-download-transcript')
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[0])
    expect(downloadLlmTranscript).toHaveBeenCalled()
    const call = vi.mocked(downloadLlmTranscript).mock.calls[0]
    expect(call[1]).toEqual({ gameId: 'game-live-1' })
  })

  it('does not offer a transcript download without LLM seats (stock server or hidden chat)', () => {
    setState({
      capabilities: { llm: false } as never,
      game: makeGameView({
        players: [makePlayer({ playerId: 'p-hero', name: 'Hero', controlled: true })],
      }),
      gameEnd: {
        won: false,
        gameInfo: 'Hero lost the game',
        matchInfo: 'Match continues',
      },
    })

    render(<GameEndDialog />)
    expect(screen.queryByTestId('end-download-transcript')).toBeNull()
  })

  it('renders the transcript download from the event-time snapshot after the board is cleared (match over)', () => {
    vi.mocked(downloadLlmTranscript).mockClear()
    setState({
      capabilities: { llm: true } as never,
      game: null,
      gameId: null,
      gameEndLlmSeats: { gameId: 'game-over-1', seats: [makeLlmConv('DeepSeek Bot')] },
      gameEnd: {
        won: false,
        gameInfo: 'Opponent has won the game',
        matchInfo: 'Opponent won the match!',
        matchView: { endTime: MATCH_END_MS },
      },
    })

    render(<GameEndDialog />)
    const button = screen.getByTestId('end-download-transcript')
    fireEvent.click(button)
    expect(downloadLlmTranscript).toHaveBeenCalledTimes(1)
    const call = vi.mocked(downloadLlmTranscript).mock.calls[0]
    expect(call[0].playerName).toBe('DeepSeek Bot')
    expect(call[1]).toEqual({ gameId: 'game-over-1' })
  })
})
