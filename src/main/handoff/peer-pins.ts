// Projects of the user's other computers that are pinned on this one. Only this computer knows about it; what the sidebar needs
// (name, color, own image, device) is kept here, so the entry stays in its place while the other computer is unreachable.
import { peerInboxDevice } from '@shared/api/peers'
import { INBOX_PROJECT_ID, type PeerDevice, type Project } from '@shared/types'
import type { Repo } from '../db/repo'

export interface PeerPin {
  /** As last seen over there. archived = archived there: remembered, but not shown until it is restored. */
  project: Project
  device: PeerDevice
}

export type SettingsStore = Pick<Repo, 'getSetting' | 'setSetting' | 'deleteSetting'>

const KEY = 'peers.pins'
/** Images on their own: they are large, the list is written again with every activity */
const iconKey = (projectId: string): string => `peers.pinIcon.${projectId}`

const read = (store: SettingsStore): Record<string, PeerPin> => store.getSetting<Record<string, PeerPin>>(KEY, {})

export interface PeerPins {
  all(): PeerPin[]
  get(projectId: string): PeerPin | null
  /** Pin, or refresh what is known about it */
  save(pin: PeerPin, icon: string | null): void
  remove(projectId: string): void
  icon(projectId: string): string | null
}

export function createPeerPins(store: SettingsStore): PeerPins {
  return {
    all: () => Object.values(read(store)),
    get: (id) => read(store)[id] ?? null,
    save({ project, device }, icon) {
      if (project.id === INBOX_PROJECT_ID || peerInboxDevice(project.id)) return
      const pins = read(store)
      // The instructions can be long and are not needed without a connection
      const next: PeerPin = { project: { ...project, instructions: '' }, device: { id: device.id, name: device.name } }
      if (JSON.stringify(pins[project.id]) !== JSON.stringify(next)) store.setSetting(KEY, { ...pins, [project.id]: next })
      if (icon === store.getSetting<string | null>(iconKey(project.id), null)) return
      if (icon) store.setSetting(iconKey(project.id), icon)
      else store.deleteSetting(iconKey(project.id))
    },
    remove(id) {
      const { [id]: gone, ...rest } = read(store)
      if (gone) store.setSetting(KEY, rest)
      store.deleteSetting(iconKey(id))
    },
    icon: (id) => store.getSetting<string | null>(iconKey(id), null)
  }
}

/** The project now belongs to this computer: its own row carries the pin from here on. true = it was pinned. */
export function takePeerPin(store: SettingsStore, projectId: string): boolean {
  if (!read(store)[projectId]) return false
  createPeerPins(store).remove(projectId)
  return true
}
