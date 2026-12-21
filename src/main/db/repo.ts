// Datenzugriff. Eine Instanz je Datenbank; der Hauptprozess nutzt die Instanz aus getRepo().
// Alle Methoden sind synchron (better-sqlite3).
import type {
  AppEventRecord,
  Artifact,
  ChecklistItem,
  ChecklistState,
  Decision,
  DecisionKind,
  DecisionOption,
  Device,
  HarnessId,
  MemoryDoc,
  MemoryDocKind,
  MemoryVersion,
  Message,
  MessageKind,
  MessageRole,
  Project,
  RoutingDecision,
  RoutingRule,
  RoutingSuggestion,
  Thread,
  ThreadStatus
} from '@shared/types'
import { type DB, newId, nowIso } from './db'
import { t } from '@shared/i18n'

type Row = Record<string, any>
const json = <T>(s: unknown, fallback: T): T => {
  if (typeof s !== 'string' || !s) return fallback
  try {
    return JSON.parse(s) as T
  } catch {
    return fallback
  }
}
const bool = (v: unknown) => v === 1 || v === true

export const mapProject = (r: Row): Project => ({
  id: r.id,
  name: r.name,
  path: r.path,
  color: r.color,
  instructions: r.instructions,
  coordinatorSessionId: r.coordinator_session_id ?? null,
  coordinatorModel: r.coordinator_model ?? null,
  coordinatorHarness: r.coordinator_harness ?? null,
  coordinatorEffort: r.coordinator_effort ?? null,
  lockedByDevice: r.locked_by_device ?? null,
  lockedAt: r.locked_at ?? null,
  pinned: bool(r.pinned),
  archived: bool(r.archived),
  location: r.location,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export const mapThread = (r: Row): Thread => ({
  id: r.id,
  projectId: r.project_id,
  title: r.title,
  status: r.status,
  harness: r.harness,
  model: r.model ?? null,
  effort: r.effort ?? null,
  taskKind: r.task_kind ?? null,
  worktreePath: r.worktree_path ?? null,
  branch: r.branch ?? null,
  sessionId: r.session_id ?? null,
  stepText: r.step_text ?? null,
  reminderAt: r.reminder_at ?? null,
  unread: bool(r.unread),
  lockedByDevice: r.locked_by_device ?? null,
  lockedAt: r.locked_at ?? null,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

export const mapMessage = (r: Row): Message => ({
  id: r.id,
  projectId: r.project_id,
  threadId: r.thread_id ?? null,
  role: r.role,
  kind: r.kind,
  content: r.content,
  meta: json(r.meta, {}),
  createdAt: r.created_at
})

const mapChecklist = (r: Row): ChecklistItem => ({
  id: r.id,
  threadId: r.thread_id,
  position: r.position,
  text: r.text,
  state: r.state
})

const mapDecision = (r: Row): Decision => ({
  id: r.id,
  projectId: r.project_id,
  threadId: r.thread_id ?? null,
  kind: r.kind,
  question: r.question,
  options: json(r.options, []),
  recommendation: r.recommendation ?? null,
  status: r.status,
  answer: r.answer ?? null,
  meta: json(r.meta, {}),
  createdAt: r.created_at,
  answeredAt: r.answered_at ?? null
})

const mapDoc = (r: Row): MemoryDoc => ({
  id: r.id,
  projectId: r.project_id ?? null,
  slug: r.slug,
  title: r.title,
  kind: r.kind,
  content: r.content,
  version: r.version,
  updatedAt: r.updated_at
})

export const mapRule = (r: Row): RoutingRule => ({
  id: r.id,
  projectId: r.project_id ?? null,
  taskKind: r.task_kind,
  match: json(r.match, {}),
  harness: r.harness,
  model: r.model ?? null,
  effort: r.effort ?? null,
  fallback: json(r.fallback, []),
  source: r.source,
  confidence: r.confidence,
  enabled: bool(r.enabled),
  appliedCount: r.applied_count,
  overriddenCount: r.overridden_count,
  lastUsedAt: r.last_used_at ?? null,
  label: r.label ?? null,
  createdBy: r.created_by,
  createdAt: r.created_at,
  updatedAt: r.updated_at
})

const mapSuggestion = (r: Row): RoutingSuggestion => ({
  id: r.id,
  projectId: r.project_id ?? null,
  rule: json(r.rule, {} as RoutingSuggestion['rule']),
  evidence: r.evidence,
  status: r.status,
  createdAt: r.created_at
})

const mapRoutingDecision = (r: Row): RoutingDecision => ({
  id: r.id,
  threadId: r.thread_id,
  projectId: r.project_id,
  taskKind: r.task_kind,
  harness: r.harness,
  model: r.model ?? null,
  ruleId: r.rule_id ?? null,
  reason: r.reason,
  fallbackUsed: bool(r.fallback_used),
  overridden: bool(r.overridden),
  createdAt: r.created_at
})

const mapDevice = (r: Row): Device => ({
  id: r.id,
  name: r.name,
  hostname: r.hostname,
  tailscaleIp: r.tailscale_ip ?? null,
  os: r.os ?? null,
  isSelf: bool(r.is_self),
  online: bool(r.online),
  leitstandRunning: bool(r.leitstand_running),
  lastSeen: r.last_seen ?? null
})

const mapArtifact = (r: Row): Artifact => ({
  id: r.id,
  projectId: r.project_id,
  threadId: r.thread_id ?? null,
  title: r.title,
  kind: r.kind,
  path: r.path,
  version: r.version,
  createdAt: r.created_at
})

const mapEvent = (r: Row): AppEventRecord => ({
  id: r.id,
  projectId: r.project_id ?? null,
  threadId: r.thread_id ?? null,
  type: r.type,
  payload: json(r.payload, {}),
  createdAt: r.created_at
})

const PROJECT_COLORS = ['#C96A4A', '#4A7FC9', '#5A9E6F', '#9B6AC9', '#C9A04A', '#4AAFC9', '#C94A7F']

/** Starting content of the goal document, in the app language. */
export function defaultGoal(): string {
  return `# ${t('Goal', undefined, 'doc')}\n\n${t('What should exist in the end, in two or three sentences.')}\n\n## ${t('Milestones')}\n- [ ] …\n`
}

/** Thread-Felder, deren Änderung als Aktivität zählt (sortiert „zuletzt“-Listen). */
// (stepText nicht: er ändert sich bei jedem Werkzeugschritt eines Laufs und würde die Listen dauernd bewegen)
const ACTIVITY_KEYS = ['status', 'lockedByDevice'] as const

export class Repo {
  constructor(readonly db: DB) {}

  // ---------- Projekte ----------
  listProjects(includeArchived = false): Project[] {
    const rows = this.db
      .prepare(`SELECT * FROM projects ${includeArchived ? '' : 'WHERE archived = 0'} ORDER BY pinned DESC, updated_at DESC`)
      .all()
    return rows.map((r) => mapProject(r as Row))
  }
  getProject(id: string): Project | null {
    const r = this.db.prepare('SELECT * FROM projects WHERE id = ?').get(id)
    return r ? mapProject(r as Row) : null
  }
  createProject(input: { name: string; path: string; color?: string; instructions?: string; id?: string }): Project {
    const now = nowIso()
    const id = input.id ?? newId('prj')
    const count = (this.db.prepare('SELECT COUNT(*) AS c FROM projects').get() as Row).c as number
    const color = input.color ?? PROJECT_COLORS[count % PROJECT_COLORS.length]
    this.db
      .prepare(
        `INSERT INTO projects (id, name, path, color, instructions, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.name, input.path, color, input.instructions ?? '', now, now)
    // Standard-Dokumente: Zielbild und Memory-Index
    this.createDoc(id, t('Goal', undefined, 'doc'), 'goal', defaultGoal(), 'system', 'zielbild')
    this.createDoc(id, 'Memory', 'memory', `# Memory\n\n${t('What the coordinator and the threads should know about this project.')}\n`, 'system', 'memory')
    return this.getProject(id)!
  }
  updateProject(id: string, patch: Partial<Project>): Project {
    const cols: Record<string, string> = {
      name: 'name',
      path: 'path',
      color: 'color',
      instructions: 'instructions',
      coordinatorSessionId: 'coordinator_session_id',
      coordinatorModel: 'coordinator_model',
      coordinatorHarness: 'coordinator_harness',
      coordinatorEffort: 'coordinator_effort',
      lockedByDevice: 'locked_by_device',
      lockedAt: 'locked_at',
      pinned: 'pinned',
      archived: 'archived',
      location: 'location'
    }
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(patch)) {
      const c = cols[k]
      if (!c) continue
      sets.push(`${c} = ?`)
      vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : v)
    }
    // updated_at = letzte echte Aktivität (neuer Thread, neue Nachricht, Umzug): Umbenennen, Anpinnen, Einstellungen
    // sortieren die Liste nicht um. Gerätewechsel (handoff/peer-server checkConflict) vergleicht damit „dort neuer“ –
    // reine Einstellungsänderungen am Ziel zählen dafür bewusst nicht.
    if (!sets.length) return this.getProject(id)!
    if ('lockedByDevice' in patch) {
      sets.push('updated_at = ?')
      vals.push(nowIso())
    }
    this.db.prepare(`UPDATE projects SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id)
    return this.getProject(id)!
  }
  touchProject(id: string): void {
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(nowIso(), id)
  }

  // ---------- Threads ----------
  listThreads(projectId: string): Thread[] {
    return this.db
      .prepare('SELECT * FROM threads WHERE project_id = ? ORDER BY updated_at DESC')
      .all(projectId)
      .map((r) => mapThread(r as Row))
  }
  listThreadsByStatus(statuses: ThreadStatus[]): Thread[] {
    const q = statuses.map(() => '?').join(',')
    return this.db
      .prepare(`SELECT * FROM threads WHERE status IN (${q}) ORDER BY updated_at DESC`)
      .all(...statuses)
      .map((r) => mapThread(r as Row))
  }
  getThread(id: string): Thread | null {
    const r = this.db.prepare('SELECT * FROM threads WHERE id = ?').get(id)
    return r ? mapThread(r as Row) : null
  }
  createThread(input: {
    projectId: string
    title: string
    harness: HarnessId
    model?: string | null
    effort?: string | null
    taskKind?: string | null
    status?: ThreadStatus
    id?: string
  }): Thread {
    const now = nowIso()
    const id = input.id ?? newId('thr')
    this.db
      .prepare(
        `INSERT INTO threads (id, project_id, title, status, harness, model, effort, task_kind, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.projectId, input.title, input.status ?? 'queued', input.harness, input.model ?? null, input.effort ?? null, input.taskKind ?? null, now, now)
    this.touchProject(input.projectId)
    return this.getThread(id)!
  }
  updateThread(id: string, patch: Partial<Thread>): Thread {
    const cols: Record<string, string> = {
      title: 'title',
      status: 'status',
      harness: 'harness',
      model: 'model',
      effort: 'effort',
      taskKind: 'task_kind',
      worktreePath: 'worktree_path',
      branch: 'branch',
      sessionId: 'session_id',
      stepText: 'step_text',
      reminderAt: 'reminder_at',
      unread: 'unread',
      lockedByDevice: 'locked_by_device',
      lockedAt: 'locked_at'
    }
    const sets: string[] = []
    const vals: unknown[] = []
    for (const [k, v] of Object.entries(patch)) {
      const c = cols[k]
      if (!c) continue
      sets.push(`${c} = ?`)
      vals.push(typeof v === 'boolean' ? (v ? 1 : 0) : v)
    }
    // updated_at = letzte echte Aktivität: Laufstatus, Umzug (dazu jede neue Nachricht, siehe addMessage). Öffnen (gelesen), Umbenennen, Erinnerung,
    // Modellwahl sortieren die Listen nicht um.
    const prev = this.getThread(id)
    const active = ACTIVITY_KEYS.some((k) => k in patch && (prev as unknown as Record<string, unknown> | null)?.[k] !== (patch as Record<string, unknown>)[k])
    if (active) {
      sets.push('updated_at = ?')
      vals.push(nowIso())
    }
    if (!sets.length) return prev!
    this.db.prepare(`UPDATE threads SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id)
    return this.getThread(id)!
  }

  // ---------- Nachrichten ----------
  listMessages(projectId: string, threadId: string | null, limit = 500): Message[] {
    const rows = threadId
      ? this.db.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at, rowid LIMIT ?').all(threadId, limit)
      : this.db
          .prepare('SELECT * FROM messages WHERE project_id = ? AND thread_id IS NULL ORDER BY created_at, rowid LIMIT ?')
          .all(projectId, limit)
    return rows.map((r) => mapMessage(r as Row))
  }
  /** Nachrichten einer Art, neueste zuerst (z. B. Ergebnis-Dateien eines Projekts oder aller Chats) */
  listMessagesByKind(kind: MessageKind, projectId?: string, limit = 2000): Message[] {
    const rows = projectId
      ? this.db.prepare('SELECT * FROM messages WHERE kind = ? AND project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(kind, projectId, limit)
      : this.db.prepare('SELECT * FROM messages WHERE kind = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(kind, limit)
    return rows.map((r) => mapMessage(r as Row))
  }
  addMessage(input: {
    projectId: string
    threadId?: string | null
    role: MessageRole
    kind?: MessageKind
    content: string
    meta?: Record<string, unknown>
  }): Message {
    const id = newId('msg')
    this.db
      .prepare(
        `INSERT INTO messages (id, project_id, thread_id, role, kind, content, meta, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.projectId, input.threadId ?? null, input.role, input.kind ?? 'text', input.content, JSON.stringify(input.meta ?? {}), nowIso())
    // Neue Nachricht = Aktivität: Thread und Projekt rücken in „zuletzt“-Listen nach oben
    const now = nowIso()
    if (input.threadId) this.db.prepare('UPDATE threads SET updated_at = ? WHERE id = ?').run(now, input.threadId)
    this.db.prepare('UPDATE projects SET updated_at = ? WHERE id = ?').run(now, input.projectId)
    return mapMessage(this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row)
  }
  /** Letzte Nachrichten, neueste zuerst (Thread oder, mit threadId null, Projekt-Chat). */
  recentMessages(projectId: string, threadId: string | null, limit = 50): Message[] {
    const rows = threadId
      ? this.db.prepare('SELECT * FROM messages WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ?').all(threadId, limit)
      : this.db
          .prepare('SELECT * FROM messages WHERE project_id = ? AND thread_id IS NULL ORDER BY created_at DESC, rowid DESC LIMIT ?')
          .all(projectId, limit)
    return rows.map((r) => mapMessage(r as Row))
  }
  getMessage(id: string): Message | null {
    const row = this.db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as Row | undefined
    return row ? mapMessage(row) : null
  }
  updateMessage(id: string, patch: { content?: string; meta?: Record<string, unknown> }): void {
    if (patch.meta !== undefined) this.db.prepare('UPDATE messages SET meta = ? WHERE id = ?').run(JSON.stringify(patch.meta), id)
    if (patch.content !== undefined) {
      this.db.prepare('UPDATE messages SET content = ? WHERE id = ?').run(patch.content, id)
      // Lokale Bearbeitung merken: nur dann signiert der Abgleich eine eigene Nachricht neu (nie eine empfangene Fassung)
      this.db.prepare("UPDATE messages SET meta = json_set(COALESCE(NULLIF(meta, ''), '{}'), '$.author_resign', json('true')) WHERE id = ?").run(id)
    }
  }

  // ---------- Checkliste ----------
  getChecklist(threadId: string): ChecklistItem[] {
    return this.db
      .prepare('SELECT * FROM checklist_items WHERE thread_id = ? ORDER BY position')
      .all(threadId)
      .map((r) => mapChecklist(r as Row))
  }
  /** Ersetzt die ganze Checkliste (so melden es die Harnesses). */
  setChecklist(threadId: string, items: { text: string; state: ChecklistState }[]): ChecklistItem[] {
    this.db.transaction(() => {
      this.db.prepare('DELETE FROM checklist_items WHERE thread_id = ?').run(threadId)
      const ins = this.db.prepare('INSERT INTO checklist_items (id, thread_id, position, text, state) VALUES (?, ?, ?, ?, ?)')
      items.forEach((it, i) => ins.run(newId('chk'), threadId, i, it.text, it.state))
    })()
    return this.getChecklist(threadId)
  }

  // ---------- Entscheidungen ----------
  listDecisions(projectId: string, onlyOpen = false): Decision[] {
    return this.db
      .prepare(`SELECT * FROM decisions WHERE project_id = ? ${onlyOpen ? "AND status = 'open'" : ''} ORDER BY created_at`)
      .all(projectId)
      .map((r) => mapDecision(r as Row))
  }
  listThreadDecisions(threadId: string): Decision[] {
    return this.db
      .prepare('SELECT * FROM decisions WHERE thread_id = ? ORDER BY created_at')
      .all(threadId)
      .map((r) => mapDecision(r as Row))
  }
  getDecision(id: string): Decision | null {
    const r = this.db.prepare('SELECT * FROM decisions WHERE id = ?').get(id)
    return r ? mapDecision(r as Row) : null
  }
  createDecision(input: {
    projectId: string
    threadId?: string | null
    kind?: DecisionKind
    question: string
    options: DecisionOption[]
    recommendation?: string | null
    meta?: Record<string, unknown>
  }): Decision {
    const id = newId('dec')
    this.db
      .prepare(
        `INSERT INTO decisions (id, project_id, thread_id, kind, question, options, recommendation, meta, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, input.projectId, input.threadId ?? null, input.kind ?? 'choice', input.question, JSON.stringify(input.options), input.recommendation ?? null, JSON.stringify(input.meta ?? {}), nowIso())
    return this.getDecision(id)!
  }
  answerDecision(id: string, answer: string, status: 'answered' | 'cancelled' = 'answered'): Decision {
    this.db.prepare('UPDATE decisions SET status = ?, answer = ?, answered_at = ? WHERE id = ?').run(status, answer, nowIso(), id)
    return this.getDecision(id)!
  }

  // ---------- Memory ----------
  listDocs(projectId: string | null, includeGlobal = true): MemoryDoc[] {
    const rows =
      projectId === null
        ? this.db.prepare('SELECT * FROM memory_docs WHERE project_id IS NULL ORDER BY kind, title').all()
        : this.db
            .prepare(
              `SELECT * FROM memory_docs WHERE project_id = ? ${includeGlobal ? 'OR project_id IS NULL' : ''} ORDER BY project_id IS NULL, kind, title`
            )
            .all(projectId)
    return rows.map((r) => mapDoc(r as Row))
  }
  getDoc(id: string): MemoryDoc | null {
    const r = this.db.prepare('SELECT * FROM memory_docs WHERE id = ?').get(id)
    return r ? mapDoc(r as Row) : null
  }
  getDocBySlug(projectId: string | null, slug: string): MemoryDoc | null {
    const r =
      projectId === null
        ? this.db.prepare('SELECT * FROM memory_docs WHERE project_id IS NULL AND slug = ?').get(slug)
        : this.db.prepare('SELECT * FROM memory_docs WHERE project_id = ? AND slug = ?').get(projectId, slug)
    return r ? mapDoc(r as Row) : null
  }
  createDoc(projectId: string | null, title: string, kind: MemoryDocKind, content: string, author: string, slug?: string): MemoryDoc {
    const id = newId('doc')
    const now = nowIso()
    const s = slug ?? slugify(title)
    this.db
      .prepare('INSERT INTO memory_docs (id, project_id, slug, title, kind, content, version, updated_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)')
      .run(id, projectId, s, title, kind, content, now)
    this.db
      .prepare('INSERT INTO memory_versions (id, doc_id, version, content, author, created_at) VALUES (?, ?, 1, ?, ?, ?)')
      .run(newId('ver'), id, content, author, now)
    return this.getDoc(id)!
  }
  /** Speichert eine neue Version (nur wenn sich der Inhalt geändert hat). */
  saveDoc(id: string, content: string, author: string): MemoryDoc {
    const doc = this.getDoc(id)
    if (!doc) throw new Error(`Memory document ${id} does not exist`)
    if (doc.content === content) return doc
    const v = doc.version + 1
    const now = nowIso()
    this.db.transaction(() => {
      this.db.prepare('UPDATE memory_docs SET content = ?, version = ?, updated_at = ? WHERE id = ?').run(content, v, now, id)
      this.db
        .prepare('INSERT INTO memory_versions (id, doc_id, version, content, author, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(newId('ver'), id, v, content, author, now)
    })()
    return this.getDoc(id)!
  }
  listVersions(docId: string): MemoryVersion[] {
    return this.db
      .prepare('SELECT * FROM memory_versions WHERE doc_id = ? ORDER BY version DESC')
      .all(docId)
      .map((r: any) => ({ id: r.id, docId: r.doc_id, version: r.version, content: r.content, author: r.author, createdAt: r.created_at }))
  }

  // ---------- Routing ----------
  listRules(projectId?: string | null): RoutingRule[] {
    const rows =
      projectId === undefined
        ? this.db.prepare('SELECT * FROM routing_rules ORDER BY project_id IS NULL, created_at').all()
        : projectId === null
          ? this.db.prepare('SELECT * FROM routing_rules WHERE project_id IS NULL ORDER BY created_at').all()
          : this.db
              .prepare('SELECT * FROM routing_rules WHERE project_id = ? OR project_id IS NULL ORDER BY project_id IS NULL, created_at')
              .all(projectId)
    return rows.map((r) => mapRule(r as Row))
  }
  getRule(id: string): RoutingRule | null {
    const r = this.db.prepare('SELECT * FROM routing_rules WHERE id = ?').get(id)
    return r ? mapRule(r as Row) : null
  }
  saveRule(rule: Partial<RoutingRule> & Pick<RoutingRule, 'taskKind' | 'harness'>): RoutingRule {
    const now = nowIso()
    if (rule.id && this.getRule(rule.id)) {
      const cur = this.getRule(rule.id)!
      const m = { ...cur, ...rule }
      this.db
        .prepare(
          `UPDATE routing_rules SET project_id=?, task_kind=?, match=?, harness=?, model=?, effort=?, fallback=?, source=?, confidence=?,
           enabled=?, applied_count=?, overridden_count=?, last_used_at=?, label=?, updated_at=? WHERE id=?`
        )
        .run(m.projectId, m.taskKind, JSON.stringify(m.match ?? {}), m.harness, m.model, m.effort, JSON.stringify(m.fallback ?? []), m.source, m.confidence, m.enabled ? 1 : 0, m.appliedCount, m.overriddenCount, m.lastUsedAt, m.label, now, rule.id)
      return this.getRule(rule.id)!
    }
    const id = rule.id ?? newId('rul')
    this.db
      .prepare(
        `INSERT INTO routing_rules (id, project_id, task_kind, match, harness, model, effort, fallback, source, confidence, enabled, label, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        id,
        rule.projectId ?? null,
        rule.taskKind,
        JSON.stringify(rule.match ?? {}),
        rule.harness,
        rule.model ?? null,
        rule.effort ?? null,
        JSON.stringify(rule.fallback ?? []),
        rule.source ?? 'user',
        rule.confidence ?? (rule.source === 'detected' ? 0.7 : 1),
        rule.enabled === false ? 0 : 1,
        rule.label ?? null,
        rule.createdBy ?? 'user',
        now,
        now
      )
    return this.getRule(id)!
  }
  deleteRule(id: string): void {
    this.db.prepare('DELETE FROM routing_rules WHERE id = ?').run(id)
  }
  bumpRuleApplied(id: string): void {
    this.db.prepare('UPDATE routing_rules SET applied_count = applied_count + 1, last_used_at = ? WHERE id = ?').run(nowIso(), id)
  }
  bumpRuleOverridden(id: string, confidenceDelta = 0): void {
    this.db
      .prepare('UPDATE routing_rules SET overridden_count = overridden_count + 1, confidence = MAX(0, MIN(1, confidence + ?)) WHERE id = ?')
      .run(confidenceDelta, id)
  }

  listSuggestions(projectId?: string | null, status: RoutingSuggestion['status'] | 'all' = 'pending'): RoutingSuggestion[] {
    const where: string[] = []
    const vals: unknown[] = []
    if (status !== 'all') {
      where.push('status = ?')
      vals.push(status)
    }
    if (projectId) {
      where.push('(project_id = ? OR project_id IS NULL)')
      vals.push(projectId)
    }
    return this.db
      .prepare(`SELECT * FROM routing_suggestions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC`)
      .all(...vals)
      .map((r) => mapSuggestion(r as Row))
  }
  getSuggestion(id: string): RoutingSuggestion | null {
    const r = this.db.prepare('SELECT * FROM routing_suggestions WHERE id = ?').get(id)
    return r ? mapSuggestion(r as Row) : null
  }
  createSuggestion(projectId: string | null, rule: RoutingSuggestion['rule'], evidence: string): RoutingSuggestion {
    const id = newId('sug')
    this.db
      .prepare('INSERT INTO routing_suggestions (id, project_id, rule, evidence, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, projectId, JSON.stringify(rule), evidence, nowIso())
    return this.getSuggestion(id)!
  }
  setSuggestionStatus(id: string, status: RoutingSuggestion['status']): void {
    this.db.prepare('UPDATE routing_suggestions SET status = ? WHERE id = ?').run(status, id)
  }

  addRoutingDecision(d: Omit<RoutingDecision, 'id' | 'createdAt' | 'overridden'> & { overridden?: boolean }): RoutingDecision {
    const id = newId('rdc')
    this.db
      .prepare(
        `INSERT INTO routing_decisions (id, thread_id, project_id, task_kind, harness, model, rule_id, reason, fallback_used, overridden, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(id, d.threadId, d.projectId, d.taskKind, d.harness, d.model, d.ruleId, d.reason, d.fallbackUsed ? 1 : 0, d.overridden ? 1 : 0, nowIso())
    return mapRoutingDecision(this.db.prepare('SELECT * FROM routing_decisions WHERE id = ?').get(id) as Row)
  }
  latestRoutingDecision(threadId: string): RoutingDecision | null {
    const r = this.db.prepare('SELECT * FROM routing_decisions WHERE thread_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(threadId)
    return r ? mapRoutingDecision(r as Row) : null
  }
  listRoutingDecisions(projectId: string): RoutingDecision[] {
    return this.db
      .prepare('SELECT * FROM routing_decisions WHERE project_id = ? ORDER BY created_at')
      .all(projectId)
      .map((r) => mapRoutingDecision(r as Row))
  }

  // ---------- Events (Protokoll) ----------
  addEvent(type: string, payload: Record<string, unknown>, projectId: string | null = null, threadId: string | null = null): AppEventRecord {
    const id = newId('evt')
    this.db
      .prepare('INSERT INTO events (id, project_id, thread_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, projectId, threadId, type, JSON.stringify(payload), nowIso())
    return mapEvent(this.db.prepare('SELECT * FROM events WHERE id = ?').get(id) as Row)
  }
  listEvents(filter: { projectId?: string; type?: string; typePrefix?: string; limit?: number } = {}): AppEventRecord[] {
    const where: string[] = []
    const vals: unknown[] = []
    if (filter.projectId) {
      where.push('project_id = ?')
      vals.push(filter.projectId)
    }
    if (filter.type) {
      where.push('type = ?')
      vals.push(filter.type)
    }
    if (filter.typePrefix) {
      where.push('type LIKE ?')
      vals.push(filter.typePrefix + '%')
    }
    return this.db
      .prepare(`SELECT * FROM events ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY created_at DESC, rowid DESC LIMIT ?`)
      .all(...vals, filter.limit ?? 200)
      .map((r) => mapEvent(r as Row))
  }

  // ---------- Geräte ----------
  listDevices(): Device[] {
    return this.db.prepare('SELECT * FROM devices ORDER BY is_self DESC, online DESC, name').all().map((r) => mapDevice(r as Row))
  }
  upsertDevice(d: Omit<Device, 'lastSeen'> & { lastSeen?: string | null }): Device {
    this.db
      .prepare(
        `INSERT INTO devices (id, name, hostname, tailscale_ip, os, is_self, online, leitstand_running, last_seen)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name=excluded.name, hostname=excluded.hostname, tailscale_ip=excluded.tailscale_ip, os=excluded.os,
           is_self=excluded.is_self, online=excluded.online, leitstand_running=excluded.leitstand_running, last_seen=COALESCE(excluded.last_seen, devices.last_seen)`
      )
      .run(d.id, d.name, d.hostname, d.tailscaleIp, d.os, d.isSelf ? 1 : 0, d.online ? 1 : 0, d.leitstandRunning ? 1 : 0, d.lastSeen ?? null)
    return mapDevice(this.db.prepare('SELECT * FROM devices WHERE id = ?').get(d.id) as Row)
  }

  // ---------- Artefakte ----------
  listArtifacts(projectId: string): Artifact[] {
    return this.db.prepare('SELECT * FROM artifacts WHERE project_id = ? ORDER BY created_at DESC').all(projectId).map((r) => mapArtifact(r as Row))
  }
  getArtifact(id: string): Artifact | null {
    const r = this.db.prepare('SELECT * FROM artifacts WHERE id = ?').get(id)
    return r ? mapArtifact(r as Row) : null
  }
  addArtifact(a: Omit<Artifact, 'id' | 'createdAt' | 'version'> & { version?: number; id?: string }): Artifact {
    const id = a.id ?? newId('art')
    this.db
      .prepare('INSERT INTO artifacts (id, project_id, thread_id, title, kind, path, version, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, a.projectId, a.threadId, a.title, a.kind, a.path, a.version ?? 1, nowIso())
    return this.getArtifact(id)!
  }

  // ---------- Einstellungen ----------
  getSetting<T>(key: string, fallback: T): T {
    const r = this.db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as Row | undefined
    return r ? json<T>(r.value, fallback) : fallback
  }
  setSetting(key: string, value: unknown): void {
    this.db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value))
  }
  deleteSetting(key: string): void {
    this.db.prepare('DELETE FROM settings WHERE key = ?').run(key)
  }
}

export function slugify(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/ß/g, 'ss')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'dokument'
  )
}
