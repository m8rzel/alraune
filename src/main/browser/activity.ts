// Aktivitätskarten im Thread: jede Browser-Aktion wird eine Nachricht kind 'activity'.
// Aufeinanderfolgende Schritte desselben Fensters werden in einer Karte zusammengefasst.
import type { BrowserAction, BrowserActivityMeta, BrowserActivityStep } from '@shared/api/browser'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { t, tn } from '@shared/i18n'

export const ACTION_LABELS: Record<BrowserAction, string> = {
  open: 'Page opened',
  snapshot: 'Page read',
  click: 'Clicked',
  type: 'Typed',
  screenshot: 'Screenshot',
  back: 'Back',
  close: 'Browser closed',
  blocked: 'Blocked'
}

/** Höchstens so viele Schritte pro Karte, danach beginnt eine neue. */
export const MAX_STEPS_PER_CARD = 12
/** Liegt der letzte Schritt länger zurück, beginnt eine neue Karte. */
export const MERGE_WINDOW_MS = 5 * 60_000

export interface StepInput {
  action: BrowserAction
  url: string | null
  title: string | null
  detail?: string
  thumbnail?: string
}

export function isBrowserActivity(m: Pick<Message, 'kind' | 'meta'> | null | undefined): boolean {
  return !!m && m.kind === 'activity' && m.meta?.activity === 'browser'
}

/** Inhaltszeile einer Karte (für Suche, Kopien, Fallback-Ansicht). */
export function activityContent(meta: BrowserActivityMeta): string {
  const last = meta.steps[meta.steps.length - 1]
  const where = meta.title || meta.url || ''
  const label = ACTION_LABELS[meta.action] ? t(ACTION_LABELS[meta.action], undefined, 'browser') : meta.action
  const head = where ? t('{action}: {where}', { action: label, where }) : label
  return meta.steps.length > 1 ? tn(meta.steps.length, '{head} ({count} step)', '{head} ({count} steps)', { head }) : last?.detail ? t('{head} – {detail}', { head, detail: last.detail }) : head
}

/**
 * Entscheidet, ob der Schritt an die letzte Nachricht angehängt wird oder eine neue Karte beginnt.
 * Anhängen nur, wenn die letzte Nachricht des Threads eine Browser-Karte desselben Fensters ist,
 * sie nicht voll ist und der letzte Schritt nicht zu lange her ist.
 */
export function mergeActivity(
  last: Pick<Message, 'kind' | 'meta'> | null | undefined,
  step: StepInput,
  windowKey: string,
  now: Date
): { mode: 'append' | 'new'; meta: BrowserActivityMeta } {
  const s: BrowserActivityStep = { action: step.action, url: step.url, title: step.title, at: now.toISOString(), ...(step.detail ? { detail: step.detail } : {}) }
  const prev = isBrowserActivity(last) ? (last!.meta as unknown as BrowserActivityMeta) : null
  const prevSteps = Array.isArray(prev?.steps) ? prev!.steps : []
  const lastAt = prevSteps.length ? Date.parse(prevSteps[prevSteps.length - 1].at) : NaN
  const canAppend =
    !!prev && prev.windowKey === windowKey && prevSteps.length < MAX_STEPS_PER_CARD && Number.isFinite(lastAt) && now.getTime() - lastAt <= MERGE_WINDOW_MS
  const base: BrowserActivityMeta = {
    activity: 'browser',
    action: step.action,
    url: step.url ?? (canAppend ? prev!.url : null),
    title: step.title ?? (canAppend ? prev!.title : null),
    windowKey,
    steps: canAppend ? [...prevSteps, s] : [s]
  }
  const thumbnail = step.thumbnail ?? (canAppend ? prev!.thumbnail : undefined)
  if (thumbnail) base.thumbnail = thumbnail
  return { mode: canAppend ? 'append' : 'new', meta: base }
}

/** Letzte Nachricht eines Threads, ohne die ganze Liste zu laden. */
function lastThreadMessage(threadId: string): Message | null {
  const r = getRepo().db.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(threadId) as
    | { id: string; project_id: string; thread_id: string | null; role: Message['role']; kind: Message['kind']; content: string; meta: string | null; created_at: string }
    | undefined
  if (!r) return null
  let meta: Record<string, unknown> = {}
  try {
    meta = r.meta ? (JSON.parse(r.meta) as Record<string, unknown>) : {}
  } catch {
    meta = {}
  }
  return { id: r.id, projectId: r.project_id, threadId: r.thread_id, role: r.role, kind: r.kind, content: r.content, meta, createdAt: r.created_at }
}

/** Legt die Aktivität im Thread an bzw. hängt sie an die letzte Karte; meldet message.created an die Oberfläche. */
export function recordBrowserActivity(scope: { projectId: string; threadId: string | null }, windowKey: string, step: StepInput): Message | null {
  if (!scope.threadId) return null // Aktivitätskarten gibt es nur im Thread
  const repo = getRepo()
  const last = lastThreadMessage(scope.threadId)
  const { mode, meta } = mergeActivity(last, step, windowKey, new Date())
  const content = activityContent(meta)
  let m: Message
  if (mode === 'append' && last) {
    repo.updateMessage(last.id, { content, meta: meta as unknown as Record<string, unknown> })
    m = { ...last, content, meta: meta as unknown as Record<string, unknown> }
  } else {
    m = repo.addMessage({ projectId: scope.projectId, threadId: scope.threadId, role: 'thread', kind: 'activity', content, meta: meta as unknown as Record<string, unknown> })
  }
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  return m
}
