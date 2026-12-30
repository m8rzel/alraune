// What the display shows: threads, limits and projects as short texts. Reads the database, changes nothing.
import type { HarnessQuota } from '@shared/api/phase2'
import { localeTag, t } from '@shared/i18n'
import { HARNESS_INITIALS, HARNESS_LABELS, INBOX_PROJECT_ID, type HarnessId, type Thread } from '@shared/types'
import { getRepo } from '../context'
import { accountLabel } from '../harness/accounts'
import { MAIN_ACCOUNT } from '@shared/api/harness-accounts'
import type { ThreadMark, ToDevice } from './protocol'
import { shortText } from './text'

const LIST_ROWS = 6
/** More than anyone has; keeps the line below MAX_LINE. */
const LIMIT_ROWS = 12
const LIMIT_WINDOWS = 3
const TITLE = 44
const DAY_MS = 86_400_000

const MARK: Partial<Record<Thread['status'], ThreadMark>> = { needs_you: 'wait', running: 'run', queued: 'run', review: 'done', done: 'done', failed: 'fail' }
const RANK: Record<ThreadMark, number> = { wait: 0, fail: 1, run: 2, done: 3 }

export interface ThreadOverview {
  run: number
  wait: number
  done: number
  threads: { m: ThreadMark; t: string }[]
}

/**
 * Running and waiting threads of this Mac; finished and failed ones of the last day that have not been looked at yet.
 * asking: names of projects whose coordinator waits for an answer; there is no thread for that, but it waits all the same.
 */
export function threadOverview(now = Date.now(), asking: string[] = []): ThreadOverview {
  const repo = getRepo()
  const elsewhere = new Set(repo.listProjects(true).filter((p) => p.archived || p.lockedByDevice).map((p) => p.id))
  const rows = repo
    .listThreadsByStatus(['needs_you', 'running', 'queued', 'review', 'done', 'failed'])
    .filter((th) => !elsewhere.has(th.projectId) && !th.lockedByDevice)
    .map((th) => ({ th, m: MARK[th.status]! }))
    .filter(({ th, m }) => m === 'wait' || m === 'run' || (th.unread && now - Date.parse(th.updatedAt) < DAY_MS))
  const count = (m: ThreadMark): number => rows.filter((r) => r.m === m).length
  return {
    run: count('run'),
    wait: count('wait') + asking.length,
    done: count('done'),
    threads: [...asking.map((title) => ({ m: 'wait' as ThreadMark, title })), ...rows.sort((a, b) => RANK[a.m] - RANK[b.m]).map(({ th, m }) => ({ m, title: th.title }))]
      .slice(0, LIST_ROWS)
      .map(({ m, title }) => ({ m, t: shortText(title, TITLE) }))
  }
}

/** Reset time as short as possible: "14:30" today, otherwise "Fr 14:30". */
export function resetText(iso: string | null, now = Date.now()): string {
  const at = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(at) || at <= now) return ''
  const time = new Date(at).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit', hour12: false })
  if (new Date(at).toDateString() === new Date(now).toDateString()) return time
  if (at - now > 6 * DAY_MS) return new Date(at).toLocaleDateString(localeTag(), { day: '2-digit', month: '2-digit' })
  return `${new Date(at).toLocaleDateString(localeTag(), { weekday: 'short' })} ${time}`
}

/** "5 Stunden" → "5 h", "7 Tage" → "7 d" (the labels are stored in German, quota/parse.ts). */
const windowText = (label: string): string => shortText(label.replace(/ (Stunden|Stunde)$/, ' h').replace(/ (Tage|Tag)$/, ' d').replace(/ Minuten$/, ' min'), 10)

const LIMIT_HARNESSES: HarnessId[] = ['claude-code', 'codex']

export function limitRows(quotas: HarnessQuota[], now = Date.now()): Extract<ToDevice, { t: 'limits' }>['rows'] {
  const out: Extract<ToDevice, { t: 'limits' }>['rows'] = []
  for (const q of quotas) {
    if (!LIMIT_HARNESSES.includes(q.harness)) continue
    const accounts = q.accounts ?? [{ ...q, accountId: MAIN_ACCOUNT }]
    accounts.forEach((a, i) => {
      const label = accountLabel(q.harness, a.accountId)
      // People name accounts after their address; that does not belong on a display on the desk
      const name = accounts.length < 2 ? HARNESS_LABELS[q.harness] : label.includes('@') ? t('Account {n}', { n: i + 1 }) : label
      const w = a.windows.slice(0, LIMIT_WINDOWS).map((x) => {
        const over = x.resetsAt !== null && Date.parse(x.resetsAt) <= now
        // After the reset the old fill level no longer counts, a new one comes with the next run
        return { l: windowText(x.label), left: over || x.usedPercent === null ? null : Math.max(0, Math.min(100, Math.round(100 - x.usedPercent))), at: resetText(x.resetsAt, now) }
      })
      if (a.status === 'limited') {
        const blocked = { l: t('Limit'), left: 0, at: resetText(a.limitedUntil, now) }
        if (!w.some((x) => x.left === 0)) w.splice(w.length > 1 ? 1 : w.length, 1, blocked)
      }
      out.push({ a: HARNESS_INITIALS[q.harness], n: shortText(name, 22), w })
    })
  }
  return out.slice(0, LIMIT_ROWS)
}

/** Projects a task can be spoken into: this Mac's, pinned first, then by last activity. */
export function talkProjects(): { id: string; name: string }[] {
  return getRepo()
    .listProjects()
    .filter((p) => p.id !== INBOX_PROJECT_ID && !p.archived && !p.lockedByDevice)
    .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, 12)
    .map((p) => ({ id: p.id, name: shortText(p.name, 24) }))
}
