import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render } from '@testing-library/react'
import {
  DEFAULT_MUSIC_SETTINGS,
  MUSIC_SETTINGS_KEY,
  loadMusicSettings,
  saveMusicSettings,
} from './persistence'
import { getState, setSetting } from './store'
import { syncSettingsFromStorage } from './actions'
import { useSettings } from './selectors'
import { soundManager } from '../audio/soundManager'
import { musicEngine } from '../audio/musicEngine'
import { useLobbyMusic } from '../audio/useLobbyMusic'
import SoundFxControls from '../settings/SoundFxControls'

const storage: Record<string, string> = {}

beforeEach(() => {
  for (const key of Object.keys(storage)) delete storage[key]
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: string) => {
      storage[key] = value
    },
    removeItem: (key: string) => {
      delete storage[key]
    },
    clear: () => {
      for (const key of Object.keys(storage)) delete storage[key]
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function musicSwitch(): HTMLElement | null {
  return document.querySelector('[data-setting="music-enabled"] [role="switch"]')
}

describe('music off by default: the first state of the store', () => {
  it('the store is built with the music off before the first render when nothing was saved', () => {
    expect(storage[MUSIC_SETTINGS_KEY]).toBeUndefined()
    expect(getState().settings.musicEnabled).toBe(false)
    expect(getState().settings.musicVolume).toBe(0.35)
  })
})

describe('music off by default: the sound settings switch', () => {
  it('opens off, turns the music on only when clicked, and writes the choice', () => {
    act(() => setSetting('musicEnabled', false))
    render(<SoundFxControls />)
    expect(musicSwitch()?.getAttribute('aria-checked')).toBe('false')

    act(() => musicSwitch()!.click())
    expect(musicSwitch()?.getAttribute('aria-checked')).toBe('true')
    expect(JSON.parse(storage[MUSIC_SETTINGS_KEY]).musicEnabled).toBe(true)

    act(() => musicSwitch()!.click())
    expect(musicSwitch()?.getAttribute('aria-checked')).toBe('false')
    expect(JSON.parse(storage[MUSIC_SETTINGS_KEY]).musicEnabled).toBe(false)
  })
})

describe('music off by default: the lobby music hook', () => {
  function Probe() {
    const settings = useSettings()
    useLobbyMusic(true, settings.musicEnabled)
    return null
  }

  it('never starts the engine while the setting is off, starts it on, stops it off again', () => {
    const start = vi.spyOn(musicEngine, 'start').mockImplementation(() => {})
    const stop = vi.spyOn(musicEngine, 'stop').mockImplementation(() => {})
    act(() => setSetting('musicEnabled', false))
    render(<Probe />)
    expect(start).not.toHaveBeenCalled()

    act(() => setSetting('musicEnabled', true))
    expect(start).toHaveBeenCalledTimes(1)
    expect(start).toHaveBeenCalledWith('lobby')

    act(() => setSetting('musicEnabled', false))
    expect(stop).toHaveBeenCalledWith('lobby')
  })
})

describe('music off by default: the music bus volume', () => {
  it('keeps the bus silent while the setting is off and audible once it is on', () => {
    act(() => {
      setSetting('musicVolume', 0.9)
      setSetting('musicEnabled', false)
    })
    expect(soundManager.isMusicAudible()).toBe(false)

    act(() => setSetting('musicEnabled', true))
    expect(soundManager.isMusicAudible()).toBe(true)

    act(() => setSetting('musicEnabled', false))
    expect(soundManager.isMusicAudible()).toBe(false)
  })
})

describe('music off by default: the stored payload', () => {
  it('defaults to off at a modest volume for a player who never saved anything', () => {
    expect(DEFAULT_MUSIC_SETTINGS).toEqual({ musicEnabled: false, musicVolume: 0.35 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: false, musicVolume: 0.35 })
  })

  it.each([
    ['a missing key', undefined],
    ['JSON null', 'null'],
    ['a bare boolean true', 'true'],
    ['a bare boolean false', 'false'],
    ['a bare string', '"true"'],
    ['a bare number', '1'],
    ['an empty object', '{}'],
    ['an empty array', '[]'],
    ['a numeric switch', '{"musicEnabled":1}'],
    ['a numeric zero switch', '{"musicEnabled":0}'],
    ['a string switch', '{"musicEnabled":"true"}'],
    ['a null switch', '{"musicEnabled":null}'],
    ['an object switch', '{"musicEnabled":{}}'],
    ['an array switch', '{"musicEnabled":[]}'],
    ['corrupt JSON', '{invalid'],
  ])('reads %s as off', (_label, raw) => {
    if (raw !== undefined) storage[MUSIC_SETTINGS_KEY] = raw
    expect(loadMusicSettings().musicEnabled).toBe(false)
  })

  it('keeps a saved on and the volume that came with it', () => {
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: true, musicVolume: 0.6 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: true, musicVolume: 0.6 })
  })

  it('keeps a saved off, and still reads the volume of a record without the switch', () => {
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: false, musicVolume: 0.5 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: false, musicVolume: 0.5 })
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicVolume: 0.5 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: false, musicVolume: 0.5 })
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: 'yes', musicVolume: 5 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: false, musicVolume: 1 })
  })

  it('round-trips a choice to leave the music off', () => {
    saveMusicSettings({ musicEnabled: false, musicVolume: 0.4 })
    expect(JSON.parse(storage[MUSIC_SETTINGS_KEY])).toEqual({ musicEnabled: false, musicVolume: 0.4 })
    expect(loadMusicSettings()).toEqual({ musicEnabled: false, musicVolume: 0.4 })
  })

  it('a storage event carrying a hand-edited record cannot turn the music on', () => {
    act(() => syncSettingsFromStorage(MUSIC_SETTINGS_KEY))
    expect(getState().settings.musicEnabled).toBe(false)
    storage[MUSIC_SETTINGS_KEY] = '{"musicEnabled":1}'
    act(() => syncSettingsFromStorage(MUSIC_SETTINGS_KEY))
    expect(getState().settings.musicEnabled).toBe(false)
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: true })
    act(() => syncSettingsFromStorage(MUSIC_SETTINGS_KEY))
    expect(getState().settings.musicEnabled).toBe(true)
    act(() => setSetting('musicEnabled', false))
  })

  it('the old default written by a volume-only change still reads as on after the upgrade', () => {
    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: true, musicVolume: 0.6 })
    expect(loadMusicSettings().musicEnabled).toBe(true)
  })
})

describe('music off by default: a reload with an empty store', () => {
  it('a fresh module reads the music as off, and as on once the on choice was saved', async () => {
    vi.resetModules()
    const coldStore = await import('./state')
    expect(coldStore.getState().settings.musicEnabled).toBe(false)

    storage[MUSIC_SETTINGS_KEY] = JSON.stringify({ musicEnabled: true, musicVolume: 0.45 })
    vi.resetModules()
    const warmStore = await import('./state')
    expect(warmStore.getState().settings.musicEnabled).toBe(true)
    expect(warmStore.getState().settings.musicVolume).toBe(0.45)
  })
})
