import { describe, expect, it } from 'vitest'
import type { TableView, TournamentView } from '../../net/types'
import { directoryTableFor } from './tournamentCandidates'
import { eventTournamentId } from './TvTournamentPanel'

function table(overrides: Partial<TableView> = {}): TableView {
  return {
    tableId: 'event-table-id',
    gameType: 'Two Player Duel',
    deckType: 'Constructed - Modern',
    tableName: 'Friday Night Magic',
    controllerName: 'host',
    additionalInfoShort: '8/8',
    additionalInfoFull: '',
    createTime: 0,
    tableState: 'DUELING',
    skillLevel: 'Casual',
    tableStateText: 'Dueling',
    seatsInfo: '8/8',
    isTournament: true,
    seats: [],
    games: [],
    quitRatio: '100',
    minimumRating: '0',
    limited: false,
    rated: false,
    passworded: false,
    spectatorsAllowed: true,
    ...overrides,
  }
}

function view(overrides: Partial<TournamentView> = {}): TournamentView {
  return {
    tournamentName: 'Friday Night Magic',
    tournamentType: 'Constructed',
    tournamentState: 'Dueling',
    constructionTime: 0,
    watchingAllowed: true,
    rounds: [],
    players: [],
    ...overrides,
  } as TournamentView
}

describe('tournament directory identity', () => {
  it('selects the event id, not the event table id', () => {
    expect(eventTournamentId(table({ tournamentId: 'event-id' }))).toBe('event-id')
  })

  it('falls back to the table id only when the server has no event id', () => {
    expect(eventTournamentId(table())).toBe('event-table-id')
  })

  it('matches the directory table by event id even when names collide', () => {
    const first = table({ tableId: 'table-a', tournamentId: 'event-a' })
    const second = table({ tableId: 'table-b', tournamentId: 'event-b' })
    expect(directoryTableFor(view(), [first, second], 'event-b')).toBe(second)
  })
})
