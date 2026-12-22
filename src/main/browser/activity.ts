// Activity cards in the thread: every browser action becomes a message of kind 'activity'.
// Consecutive steps of the same window are combined into one card.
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

/** At most this many steps per card; after that a new one begins. */
export const MAX_STEPS_PER_CARD = 12
/** If the last step is longer ago than this, a new card begins. */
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

/** Content line of a card (for search, copies, fallback view). */
export function activityContent(meta: BrowserActivityMeta): string {
  const last = meta.steps[meta.steps.length - 1]
  const where = meta.title || meta.url || ''
  const label = ACTION_LABELS[meta.action] ? t(ACTION_LABELS[meta.action], undefined, 'browser') : meta.action
  const head = where ? t('{action}: {where}', { action: label, where }) : label
  return meta.steps.length > 1 ? tn(meta.steps.length, '{head} ({count} step)', '{head} ({count} steps)', { head }) : last?.detail ? t('{head} – {detail}', { head, detail: last.detail }) : head
}

/**
 * Decides whether the step is appended to the last message or starts a new card.
 * Append only if the thread's last message is a browser card of the same window,
 * it is not full and the last step is not too long ago.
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

/** Last message of a thread, without loading the whole list. */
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

/** Creates the activity in the thread or appends it to the last card; reports message.created to the UI. */
export function recordBrowserActivity(scope: { projectId: string; threadId: string | null }, windowKey: string, step: StepInput): Message | null {
  if (!scope.threadId) return null // Activity cards exist only in the thread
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
