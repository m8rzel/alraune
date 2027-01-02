// Last known scheduled tasks of the user's other computers, so that they stay visible while a computer is off.
import type { ScheduleHost } from '@shared/api/hub'
import type { PeerDevice } from '@shared/types'
import type { SettingsStore } from './peer-pins'

const KEY = 'peers.schedules'

export interface CachedSchedules {
  device: PeerDevice
  host: ScheduleHost
}

export interface ScheduleCache {
  all(): CachedSchedules[]
  get(deviceId: string): CachedSchedules | null
  save(device: PeerDevice, host: ScheduleHost): void
  /** Forget computers that no longer belong to the user */
  keep(deviceIds: string[]): void
}

export function createScheduleCache(store: Pick<SettingsStore, 'getSetting' | 'setSetting'>): ScheduleCache {
  const read = (): Record<string, CachedSchedules> => store.getSetting<Record<string, CachedSchedules>>(KEY, {})
  return {
    all: () => Object.values(read()),
    get: (id) => read()[id] ?? null,
    save(device, host) {
      const before = read()
      // Signed in to Tailscale again, a computer comes back under a new ID: its old entry would stay forever
      const next = Object.fromEntries(Object.entries(before).filter(([id, c]) => id === device.id || c.device.name !== device.name))
      next[device.id] = { device: { id: device.id, name: device.name }, host }
      if (JSON.stringify(before) !== JSON.stringify(next)) store.setSetting(KEY, next)
    },
    keep(ids) {
      const before = Object.entries(read())
      const next = before.filter(([id]) => ids.includes(id))
      if (next.length !== before.length) store.setSetting(KEY, Object.fromEntries(next))
    }
  }
}
