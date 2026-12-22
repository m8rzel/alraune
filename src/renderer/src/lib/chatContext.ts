// Hand context from an artifact (e.g. the selection in the board editor) to the composer of a thread or the project chat:
// the view switches there, the composer attaches the context as an attachment – only the user sends it.
import type { ConnectorPick, HubArtifact } from '@shared/api/hub'
import { invoke } from './api'
import { openContent, setContentExpanded } from './contentTabs'
import type { useStore } from './store'

export type ChatContext = { label: string; content: string; /** Picture that goes along as its own attachment (already stored in the attachments folder) */ image?: { path: string; name: string } }

/** Not picked up after 60 s: expires (e.g. if the view switch failed) */
const TTL = 60_000
const pending = new Map<string, (ChatContext & { at: number })[]>()
const listeners = new Set<(key: string) => void>()

export const chatKey = (pick: ConnectorPick | null | undefined): string | null =>
  !pick ? null : pick.kind === 'thread' ? `t:${pick.threadId}` : pick.kind === 'coordinator' ? `p:${pick.projectId}` : null

/** Takes (and removes) everything waiting for this composer */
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

/** Switches to the artifact's project: chat on the left, artifact on the right as a tab. */
export function chatWithArtifact(s: ReturnType<typeof useStore>, a: Pick<HubArtifact, 'id' | 'title' | 'projectId' | 'threadId'>, threadExists: boolean): void {
  openContent(a.projectId, { kind: 'artifact', artifactId: a.id, title: a.title })
  setContentExpanded(a.projectId, false)
  if (a.threadId && threadExists) s.openThread(a.projectId, a.threadId)
  else s.openProject(a.projectId)
}

/** Attach context to the design's thread (otherwise the project chat) and switch there. Returns the target for the notice. */
export async function chatAboutDesign(s: ReturnType<typeof useStore>, artifactId: string, ctx: ChatContext): Promise<'thread' | 'chat'> {
  const t = await invoke('hub.design.chatTarget', artifactId)
  queue(t.threadId ? `t:${t.threadId}` : `p:${t.projectId}`, ctx)
  chatWithArtifact(s, { id: artifactId, title: t.title, projectId: t.projectId, threadId: t.threadId }, !!t.threadId)
  return t.threadId ? 'thread' : 'chat'
}
