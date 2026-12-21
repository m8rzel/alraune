// Aktivitätskarten der App-Steuerung im Thread (Nachricht kind 'activity', meta.activity 'app').
// Statuskarte „Berechtigung fehlt“ höchstens einmal hintereinander; Aktionen derselben App werden zu einer Karte zusammengefasst.
import type { AppControlAction, AppControlActivityMeta, AppControlStatus, AppControlStep } from '@shared/api/browser'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { formatAppControlStatus } from './app-control'
import { t, tn } from '@shared/i18n'

export const APP_ACTION_LABELS: Record<AppControlAction, string> = {
  status: 'Checked status',
  list: 'Listed apps',
  focus: 'Brought to front',
  tree: 'Read UI elements',
  click: 'Pressed',
  type: 'Typed',
  blocked: 'Denied'
}

export const MAX_APP_STEPS = 12
export const APP_MERGE_WINDOW_MS = 5 * 60_000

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

const isAppCard = (m: Message | null): m is Message => !!m && m.kind === 'activity' && m.meta?.activity === 'app'

/** Statuskarte (z. B. „Berechtigung fehlt“). Steht dieselbe Karte schon zuletzt im Thread, keine zweite. */
export function recordAppControlActivity(scope: { projectId: string; threadId: string | null }, status: AppControlStatus): Message | null {
  if (!scope.threadId) return null
  const last = lastThreadMessage(scope.threadId)
  if (isAppCard(last) && last.meta.action === 'status' && last.meta.trusted === status.trusted) return last
  const meta: AppControlActivityMeta = { activity: 'app', action: 'status', trusted: status.trusted, platform: process.platform, missing: status.missing }
  const m = getRepo().addMessage({
    projectId: scope.projectId,
    threadId: scope.threadId,
    role: 'thread',
    kind: 'activity',
    content: formatAppControlStatus(status),
    meta: meta as unknown as Record<string, unknown>
  })
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  return m
}

/** Reine Entscheidung: an die letzte Karte anhängen oder neue Karte. */
export function mergeAppActivity(
  last: Pick<Message, 'kind' | 'meta'> | null,
  step: { action: AppControlAction; app: string | null; detail?: string },
  now: Date
): { mode: 'append' | 'new'; meta: AppControlActivityMeta } {
  const s: AppControlStep = { action: step.action, at: now.toISOString(), ...(step.detail ? { detail: step.detail } : {}) }
  const prev = last && last.kind === 'activity' && last.meta?.activity === 'app' ? (last.meta as unknown as AppControlActivityMeta) : null
  const prevSteps = Array.isArray(prev?.steps) ? prev!.steps : []
  const lastAt = prevSteps.length ? Date.parse(prevSteps[prevSteps.length - 1].at) : NaN
  const sameApp = !!prev && prev.action !== 'status' && (prev.app ?? null) === (step.app ?? prev.app ?? null)
  const canAppend = sameApp && prevSteps.length < MAX_APP_STEPS && Number.isFinite(lastAt) && now.getTime() - lastAt <= APP_MERGE_WINDOW_MS
  return {
    mode: canAppend ? 'append' : 'new',
    meta: {
      activity: 'app',
      action: step.action,
      trusted: true,
      platform: process.platform,
      missing: [],
      app: step.app ?? (canAppend ? (prev!.app ?? null) : null),
      steps: canAppend ? [...prevSteps, s] : [s]
    }
  }
}

export function appActivityContent(meta: AppControlActivityMeta): string {
  const steps = meta.steps ?? []
  const last = steps[steps.length - 1]
  const label = APP_ACTION_LABELS[meta.action] ? t(APP_ACTION_LABELS[meta.action]) : meta.action
  const head = `${label}${meta.app ? `: ${meta.app}` : ''}`
  return steps.length > 1 ? `${head} (${tn(steps.length, '{count} step', '{count} steps')})` : last?.detail ? `${head} – ${last.detail}` : head
}

/** Aktion als Aktivitätskarte im Thread (zusammengefasst je App). */
export function recordAppAction(scope: { projectId: string; threadId: string | null }, step: { action: AppControlAction; app: string | null; detail?: string }): Message | null {
  if (!scope.threadId) return null
  const repo = getRepo()
  const last = lastThreadMessage(scope.threadId)
  const { mode, meta } = mergeAppActivity(last, step, new Date())
  const content = appActivityContent(meta)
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
