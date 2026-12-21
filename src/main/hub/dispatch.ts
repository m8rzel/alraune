// Anbindung an Threads und Koordinator. Austauschbar, damit Hub-Logik ohne Electron/Agent SDK testbar bleibt.
import type { StartThreadInput } from '@shared/ipc'
import type { Thread } from '@shared/types'

export interface HubDispatcher {
  /** Nachricht an einen bestehenden Thread (threads/manager sendToThread). */
  sendToThread(threadId: string, text: string, opts?: { from?: 'user' | 'schedule' }): Promise<void>
  /** Nachricht in den Projekt-Chat an den Koordinator (wie chat.send). */
  sendChat(projectId: string, text: string): Promise<void> | void
  /** Neuen Thread starten (threads/manager startThread). */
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

/** Für Tests: eigene Anbindung setzen; ohne Argument zurück auf den Standard. */
export function setDispatcherForTests(d?: HubDispatcher): void {
  current = d ?? defaultDispatcher
}
