// Activity cards of the simulator tools in the thread (message kind 'activity', meta.activity 'simulator').
// Consecutive steps on the same device share one card.
import type { SimAction, SimActivityMeta } from '@shared/api/simulator'
import { t, tn } from '@shared/i18n'
import type { Message } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'

export const SIM_ACTION_LABELS: Record<SimAction, string> = {
  open: 'Opened simulator',
  run: 'Started app',
  snapshot: 'Read screen',
  tap: 'Tapped',
  swipe: 'Swiped',
  type: 'Typed text',
  button: 'Pressed button',
  screenshot: 'Took a screenshot',
  logs: 'Read logs',
  url: 'Opened address',
  close: 'Closed simulator'
}

const MAX_STEPS = 40
const MERGE_WINDOW_MS = 5 * 60_000

export interface SimStep {
  action: SimAction
  detail?: string
  thumbnail?: string
}

export function mergeSimActivity(last: Pick<Message, 'kind' | 'meta'> | null, device: string, step: SimStep, now: Date): { append: boolean; meta: SimActivityMeta } {
  const prev = last?.kind === 'activity' && last.meta?.activity === 'simulator' ? (last.meta as unknown as SimActivityMeta) : null
  const lastAt = Date.parse(prev?.steps.at(-1)?.at ?? '')
  const append = !!prev && prev.device === device && prev.steps.length < MAX_STEPS && now.getTime() - lastAt <= MERGE_WINDOW_MS
  const s = { action: step.action, at: now.toISOString(), ...(step.detail ? { detail: step.detail } : {}) }
  const thumbnail = step.thumbnail ?? (append ? prev!.thumbnail : undefined)
  return { append, meta: { activity: 'simulator', action: step.action, device, steps: append ? [...prev!.steps, s] : [s], ...(thumbnail ? { thumbnail } : {}) } }
}

export function recordSimActivity(scope: { projectId: string; threadId: string }, device: string, step: SimStep): void {
  const repo = getRepo()
  // The tool calls lie between two steps and do not separate them; a text of the agent does
  const row = repo.db.prepare("SELECT id FROM messages WHERE thread_id = ? AND kind NOT IN ('tool_use', 'tool_result') ORDER BY created_at DESC, rowid DESC LIMIT 1").get(scope.threadId) as { id: string } | undefined
  const last = row ? repo.getMessage(row.id) : null
  const { append, meta } = mergeSimActivity(last, device, step, new Date())
  const label = t(SIM_ACTION_LABELS[step.action])
  const content = `${label}: ${device}${meta.steps.length > 1 ? ` (${tn(meta.steps.length, '{count} step', '{count} steps')})` : step.detail ? ` – ${step.detail}` : ''}`
  const stored = meta as unknown as Record<string, unknown>
  let m: Message
  if (append && last) {
    repo.updateMessage(last.id, { content, meta: stored })
    m = { ...last, content, meta: stored }
  } else m = repo.addMessage({ projectId: scope.projectId, threadId: scope.threadId, role: 'thread', kind: 'activity', content, meta: stored })
  emitUi({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
}
