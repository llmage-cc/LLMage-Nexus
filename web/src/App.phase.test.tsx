import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { initialState, setState } from './state/state'
import { resetProxyConfigCache } from './net/proxyConfig'

vi.mock('./state/store', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./state/store')>()
  return { ...actual, doConnect: vi.fn(async () => {}), probeProxyConfig: vi.fn(async () => ({})) }
})

const rootPhase = () => document.querySelector('.screen-root')?.getAttribute('data-phase')

describe('App — observable phase', () => {
  beforeEach(() => {
    setState({ ...initialState, phase: 'idle' })
    resetProxyConfigCache()
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404, json: async () => ({}) })))
  })

  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
    resetProxyConfigCache()
    setState(initialState)
  })

  it('publishes data-phase on the root and updates it when the phase changes', async () => {
    render(<App />)
    await waitFor(() => expect(rootPhase()).toBe('idle'))

    act(() => setState({ phase: 'lobby' }))
    await waitFor(() => expect(rootPhase()).toBe('lobby'))
  })
})
