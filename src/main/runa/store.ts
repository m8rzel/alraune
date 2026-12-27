// Storage of Runa's mandates, diary and settings.
import { HARNESS_IDS } from '@shared/types'
import {
  RUNA_DEFAULTS,
  RUNA_INTERVALS,
  RUNA_RIGHTS,
  RUNA_ROLES,
  RUNA_TONES,
  type RunaLogEntry,
  type RunaLogKind,
  type RunaMandate,
  type RunaMandateInput,
  type RunaSettings
} from '@shared/api/runa'
import { HARNESS_EFFORTS } from '@shared/api/phase2'
import { t } from '@shared/i18n'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { newId, nowIso } from '../db/db'

type Row = Record<string, any>
const db = () => getRepo().db
const SETTINGS_KEY = 'runa.settings'
const LOG_DAYS = 14

export const runaChanged = (projectId: string | null = null): void => emitUi({ type: 'runa.updated', projectId })

const mapMandate = (r: Row): RunaMandate => ({
  projectId: r.project_id,
  role: r.role,
  persona: r.persona,
  tone: r.tone,
  goal: r.goal,
  done: JSON.parse(r.done || '[]') as string[],
  met: JSON.parse(r.met || '[]') as boolean[],
  rights: r.rights,
  maxRounds: r.max_rounds,
  round: r.round,
  status: r.status,
  note: r.note,
  lastLookAt: r.last_look_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export function listMandates(): RunaMandate[] {
  return (db().prepare('SELECT * FROM runa_mandates ORDER BY created_at').all() as Row[]).map(mapMandate)
}

export function getMandate(projectId: string): RunaMandate | null {
  const r = db().prepare('SELECT * FROM runa_mandates WHERE project_id = ?').get(projectId) as Row | undefined
  return r ? mapMandate(r) : null
}

const oneOf = <T extends string>(list: readonly T[], v: unknown, fallback: T): T => (list.includes(v as T) ? (v as T) : fallback)

/** New or changed mandate: rounds start again and she looks at the project with the next heartbeat. */
export function saveMandate(input: RunaMandateInput): RunaMandate {
  if (!getRepo().getProject(input.projectId)) throw new Error(t('Project not found'))
  const goal = input.goal?.trim()
  if (!goal) throw new Error(t('Runa needs a goal'))
  const done = (input.done ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 12)
  const rounds = Math.min(20, Math.max(1, Math.round(input.maxRounds) || 6))
  const now = nowIso()
  db()
    .prepare(
      `INSERT INTO runa_mandates (project_id, role, persona, tone, goal, done, rights, max_rounds, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project_id) DO UPDATE SET role=excluded.role, persona=excluded.persona, tone=excluded.tone, goal=excluded.goal, done=excluded.done, rights=excluded.rights,
         max_rounds=excluded.max_rounds, round=0, status='active', note='', met='[]', fingerprint=NULL, updated_at=excluded.updated_at`
    )
    .run(
      input.projectId,
      oneOf(RUNA_ROLES, input.role, 'review'),
      (input.persona ?? '').trim().slice(0, 600),
      oneOf(RUNA_TONES, input.tone, 'clear'),
      goal.slice(0, 1200),
      JSON.stringify(done),
      oneOf(RUNA_RIGHTS, input.rights, getRunaSettings().rights),
      rounds,
      now,
      now
    )
  runaChanged(input.projectId)
  return getMandate(input.projectId)!
}

export function patchMandate(projectId: string, patch: Partial<Pick<RunaMandate, 'round' | 'status' | 'note' | 'lastLookAt' | 'met'>> & { fingerprint?: string | null }): RunaMandate | null {
  const cols: Record<string, string> = { round: 'round', status: 'status', note: 'note', met: 'met', lastLookAt: 'last_look_at', fingerprint: 'fingerprint' }
  const keys = Object.keys(patch).filter((k) => k in cols)
  if (keys.length) {
    db()
      .prepare(`UPDATE runa_mandates SET ${keys.map((k) => `${cols[k]} = ?`).join(', ')}, updated_at = ? WHERE project_id = ?`)
      .run(...keys.map((k) => (k === 'met' ? JSON.stringify(patch.met) : (patch as Row)[k])), nowIso(), projectId)
    runaChanged(projectId)
  }
  return getMandate(projectId)
}

export function storedFingerprint(projectId: string): string | null {
  return (db().prepare('SELECT fingerprint FROM runa_mandates WHERE project_id = ?').get(projectId) as Row | undefined)?.fingerprint ?? null
}

export function removeMandate(projectId: string): void {
  db().prepare('DELETE FROM runa_mandates WHERE project_id = ?').run(projectId)
  runaChanged(projectId)
}

// ---------- Diary ----------

export function addLog(projectId: string | null, kind: RunaLogKind, text = '', opts: { ownRun?: boolean; at?: string } = {}): void {
  const at = opts.at ?? nowIso()
  db().prepare('INSERT INTO runa_log (id, project_id, kind, text, own_run, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(newId('rlg'), projectId, kind, text.slice(0, 2000), opts.ownRun ? 1 : 0, at)
  db().prepare('DELETE FROM runa_log WHERE created_at < ?').run(new Date(Date.now() - LOG_DAYS * 86_400_000).toISOString())
  runaChanged(projectId)
}

export function listLog(sinceIso: string, limit = 600): RunaLogEntry[] {
  const rows = db().prepare('SELECT * FROM runa_log WHERE created_at >= ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(sinceIso, limit) as Row[]
  return rows.map((r) => ({ id: r.id, projectId: r.project_id ?? null, kind: r.kind, text: r.text, createdAt: r.created_at }))
}

export function ownRunsSince(sinceIso: string): number {
  return (db().prepare('SELECT COUNT(*) AS n FROM runa_log WHERE own_run = 1 AND created_at >= ?').get(sinceIso) as { n: number }).n
}

// ---------- Settings ----------

const hour = (v: unknown, fallback: number) => (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 24 ? (v as number) : fallback)

function clean(s: Partial<RunaSettings>): RunaSettings {
  const harness = s.harness && HARNESS_IDS.includes(s.harness) ? s.harness : null
  return {
    intervalMinutes: (RUNA_INTERVALS as readonly number[]).includes(s.intervalMinutes as number) ? s.intervalMinutes! : RUNA_DEFAULTS.intervalMinutes,
    fromHour: hour(s.fromHour, RUNA_DEFAULTS.fromHour),
    toHour: hour(s.toHour, RUNA_DEFAULTS.toHour),
    maxRunsPerDay: Number.isInteger(s.maxRunsPerDay) ? Math.min(200, Math.max(1, s.maxRunsPerDay!)) : RUNA_DEFAULTS.maxRunsPerDay,
    rights: oneOf(RUNA_RIGHTS, s.rights, RUNA_DEFAULTS.rights),
    harness,
    // Both belong to the fixed harness
    model: (harness && s.model?.trim().slice(0, 80)) || null,
    effort: harness && s.effort && HARNESS_EFFORTS[harness].includes(s.effort) ? s.effort : null
  }
}

export const getRunaSettings = (): RunaSettings => clean(getRepo().getSetting<Partial<RunaSettings>>(SETTINGS_KEY, {}) ?? {})

export function saveRunaSettings(patch: Partial<RunaSettings>): RunaSettings {
  const before = getRunaSettings()
  // Another harness does not know the model of the previous one
  const switched = patch.harness !== undefined && patch.harness !== before.harness
  const next = clean({ ...before, ...(switched ? { model: null, effort: null } : {}), ...patch })
  getRepo().setSetting(SETTINGS_KEY, next)
  // One choice for all projects
  if (patch.rights) db().prepare('UPDATE runa_mandates SET rights = ?').run(next.rights)
  runaChanged()
  return next
}
