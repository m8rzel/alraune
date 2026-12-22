// Kontext aus einem Artefakt (z. B. die Auswahl im Board-Editor) an den Composer eines Threads oder des Projekt-Chats
// übergeben: Die Ansicht wechselt dorthin, der Composer hängt den Kontext als Anhang an – gesendet wird erst vom Nutzer.
import type { ConnectorPick, HubArtifact } from '@shared/api/hub'
import { invoke } from './api'
import { openContent, setContentExpanded } from './contentTabs'
import type { useStore } from './store'

export type ChatContext = { label: string; content: string; /** Picture that goes along as its own attachment (already stored in the attachments folder) */ image?: { path: string; name: string } }

/** Nicht abgeholt nach 60 s: verfällt (z. B. wenn der Ansichtswechsel scheiterte) */
const TTL = 60_000
const pending = new Map<string, (ChatContext & { at: number })[]>()
const listeners = new Set<(key: string) => void>()

export const chatKey = (pick: ConnectorPick | null | undefined): string | null =>
  !pick ? null : pick.kind === 'thread' ? `t:${pick.threadId}` : pick.kind === 'coordinator' ? `p:${pick.projectId}` : null

/** Holt (und entfernt) alles, was für diesen Composer wartet */
export function takeChatContext(key: string): ChatContext[] {
  const list = pending.get(key) ?? []
  pending.delete(key)
  return list.filter((c) => Date.now() - c.at < TTL).map(({ label, content, image }) => ({ label, content, image }))
}

export function onChatContext(fn: (key: string) => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

function queue(key: string, ctx: ChatContext): void {
  pending.set(key, [...(pending.get(key) ?? []), { ...ctx, at: Date.now() }].slice(-5))
  listeners.forEach((fn) => fn(key))
}

/** Context for a thread's composer without changing the view (e.g. an element from the simulator). */
export function addToThreadChat(threadId: string, ctx: ChatContext): void {
  queue(`t:${threadId}`, ctx)
}

/** Wechselt ins Projekt des Artefakts: Chat links, Artefakt rechts als Tab. */
export function chatWithArtifact(s: ReturnType<typeof useStore>, a: Pick<HubArtifact, 'id' | 'title' | 'projectId' | 'threadId'>, threadExists: boolean): void {
  openContent(a.projectId, { kind: 'artifact', artifactId: a.id, title: a.title })
  setContentExpanded(a.projectId, false)
  if (a.threadId && threadExists) s.openThread(a.projectId, a.threadId)
  else s.openProject(a.projectId)
}

/** Kontext an den Thread des Designs (sonst Projekt-Chat) hängen und dorthin wechseln. Liefert das Ziel für den Hinweis. */
export async function chatAboutDesign(s: ReturnType<typeof useStore>, artifactId: string, ctx: ChatContext): Promise<'thread' | 'chat'> {
  const t = await invoke('hub.design.chatTarget', artifactId)
  queue(t.threadId ? `t:${t.threadId}` : `p:${t.projectId}`, ctx)
  chatWithArtifact(s, { id: artifactId, title: t.title, projectId: t.projectId, threadId: t.threadId }, !!t.threadId)
  return t.threadId ? 'thread' : 'chat'
}
