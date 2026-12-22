// Connection to threads and the coordinator. Swappable so the hub logic stays testable without Electron/Agent SDK.
import type { StartThreadInput } from '@shared/ipc'
import type { Thread } from '@shared/types'

export interface HubDispatcher {
  /** Message to an existing thread (threads/manager sendToThread). */
  sendToThread(threadId: string, text: string, opts?: { from?: 'user' | 'schedule' }): Promise<void>
  /** Message to the coordinator in the project chat (like chat.send). */
  sendChat(projectId: string, text: string): Promise<void> | void
  /** Start a new thread (threads/manager startThread). */
  startThread(input: StartThreadInput): Promise<Thread>
}

const defaultDispatcher: HubDispatcher = {
  async sendToThread(threadId, text, opts) {
    const { sendToThread } = await import('../threads/manager')
    await sendToThread(threadId, text, { from: opts?.from ?? 'user' })
  },
  async sendChat(projectId, text) {
    const { sendChat } = await import('../coordinator/coordinator')
    sendChat(projectId, text)
  },
  async startThread(input) {
    const { startThread } = await import('../threads/manager')
    return startThread({ ...input, startedBy: 'user' })
  }
}

let current: HubDispatcher = defaultDispatcher

export function getDispatcher(): HubDispatcher {
  return current
}

/** For tests: set a custom connection; without an argument back to the default. */
export function setDispatcherForTests(d?: HubDispatcher): void {
  current = d ?? defaultDispatcher
}
