// Updater: start errors visible, every click ends in "Up to date", "downloading" or "Check failed".
import { EventEmitter } from 'node:events'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const handlers = new Map<string, (...a: unknown[]) => unknown>()
vi.mock('electron', () => ({ app: { isPackaged: true, getVersion: () => '0.1.12', on: () => undefined } }))
vi.mock('../src/main/ipc/handle', () => ({ handle: (ch: string, fn: (...a: unknown[]) => unknown) => handlers.set(ch, fn) }))
vi.mock('../src/main/bus', () => ({ emitUi: () => undefined }))
vi.mock('../src/main/threads/manager', () => ({ runningCount: () => 0 }))

const { initUpdater, pickAutoUpdater, CHECK_TIMEOUT_MS } = await import('../src/main/updater')

type State = { status: string; error?: string; version?: string }
const state = () => handlers.get('update.state')!() as State
const click = () => handlers.get('update.check')!() as Promise<State>

function fake(check: () => Promise<unknown>) {
  return Object.assign(new EventEmitter(), { checkForUpdates: vi.fn(check), quitAndInstall: vi.fn() })
}

beforeEach(() => handlers.clear())

describe('pickAutoUpdater', () => {
  it('finds autoUpdater in the default export (ESM import of CommonJS)', () => {
    const au = {}
    expect(pickAutoUpdater({ default: { autoUpdater: au } })).toBe(au)
    expect(pickAutoUpdater({ autoUpdater: au })).toBe(au)
    expect(pickAutoUpdater({ default: {} })).toBeNull()
  })
})

describe('initUpdater', () => {
  it('reports a start error as error instead of silently idle', async () => {
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: {} }) })
    expect(state().status).toBe('error')
    expect(state().error).toMatch(/nicht gestartet/)
    const r = await click()
    expect(r.status).toBe('error')
  })

  it('click without update: checking → up to date, even if no listener fires', async () => {
    const u = fake(async () => ({ isUpdateAvailable: false, updateInfo: { version: '0.1.12' } }))
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
    const p = click()
    expect(state().status).toBe('checking')
    expect((await p).status).toBe('none')
  })

  it('click with update: version is downloaded', async () => {
    const u = fake(async () => ({ isUpdateAvailable: true, updateInfo: { version: '0.1.17' }, downloadPromise: Promise.resolve() }))
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
    const r = await click()
    expect(r).toMatchObject({ status: 'downloading', version: '0.1.17' })
  })

  it('checkForUpdates() === null counts as an error', async () => {
    const u = fake(async () => null)
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
    const r = await click()
    expect(r.status).toBe('error')
    expect(r.error).toMatch(/nicht aktiv/)
  })

  it('network error on click is shown', async () => {
    const u = fake(async () => Promise.reject(new Error('net::ERR_INTERNET_DISCONNECTED')))
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
    const r = await click()
    expect(r).toMatchObject({ status: 'error', error: 'net::ERR_INTERNET_DISCONNECTED' })
  })

  it('click during a failing background check does not falsely report "up to date"', async () => {
    let fail!: (e: Error) => void
    let n = 0
    const u = fake(() => {
      n++
      if (n === 1) return Promise.resolve({ isUpdateAvailable: false, updateInfo: { version: '0.1.12' } })
      if (n === 2) return new Promise((_, rej) => (fail = rej))
      return Promise.reject(new Error('offline'))
    })
    await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
    expect((await click()).status).toBe('none')
    const { check } = await import('../src/main/updater')
    const bg = check(false)
    const p = click()
    fail(new Error('offline'))
    await bg
    expect(await p).toMatchObject({ status: 'error', error: 'offline' })
    expect(u.checkForUpdates).toHaveBeenCalledTimes(3)
  })

  it('hanging check ends after the timeout', async () => {
    vi.useFakeTimers()
    try {
      const u = fake(() => new Promise(() => {}))
      await initUpdater({ enabled: true, timers: false, load: async () => ({ default: { autoUpdater: u } }) })
      const p = click()
      await vi.advanceTimersByTimeAsync(CHECK_TIMEOUT_MS + 10)
      const r = await p
      expect(r.status).toBe('error')
      expect(r.error).toMatch(/keine Antwort/)
    } finally {
      vi.useRealTimers()
    }
  })
})
