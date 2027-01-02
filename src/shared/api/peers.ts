// Projects and chats of the user's other computers (src/main/handoff/peers.ts), shown and controlled from here.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { HandoffChanges, ReplaceOptions } from '../ipc'
import { INBOX_PROJECT_ID, type PeerDevice, type Project, type Thread } from '../types'

/** Separates the built-in project "No project" from the computer it belongs to: every computer has one under the same ID. */
const AT = '@'

/** ID of another computer's "No project" here, e.g. prj_inbox@n123 */
export const peerInboxId = (deviceId: string): string => `${INBOX_PROJECT_ID}${AT}${deviceId}`

/** Computer behind such an ID, null for every other project */
export function peerInboxDevice(projectId: string | null | undefined): string | null {
  const prefix = INBOX_PROJECT_ID + AT
  return projectId?.startsWith(prefix) ? projectId.slice(prefix.length) : null
}

/** One's own "No project" or the one of another computer */
export const isInbox = (projectId: string | null | undefined): boolean => projectId === INBOX_PROJECT_ID || !!peerInboxDevice(projectId)

export type PeerProject = Project & { device: PeerDevice }
export type PeerChat = Thread & { device: PeerDevice }

export interface PeersApi {
  /**
   * Projects that run on another reachable computer, also those handed off from here. Without archived ones.
   * pinned = pinned on this computer; those also come while their computer is unreachable (device.offline).
   */
  'peers.projects': () => PeerProject[]
  /** Chats without a project on the other reachable computers */
  'peers.chats': () => PeerChat[]
  /** Own images of these projects (data URLs) */
  'peers.icons': () => Record<string, string>
  /** Pin or unpin a project of another computer in the sidebar here; nothing changes over there */
  'peers.pin': (projectId: string, pinned: boolean) => void
  /** Continue a project of another computer here (device handoff started from the receiving side) */
  'peers.bringHere': (projectId: string, opts?: ReplaceOptions & { moveSchedules?: boolean }) => HandoffChanges | null
}
