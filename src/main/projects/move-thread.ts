// Thread in ein anderes Projekt verschieben.
//
// Regeln: nur wenn der Thread nicht läuft (kein aktiver Lauf, Status nicht running/queued) und auf keine Karte wartet;
// beide Projekte lokal und nicht auf einem anderen Gerät; Zielordner ist ein Git-Repo.
// Worktree und Branch hängen am Quell-Repo, daher drei Fälle (ThreadMoveMode):
// - plain: kein eigener Worktree (mehr). Im Ziel wird sofort ein neuer eigener Worktree angelegt (der alte Branch bleibt im Quell-Repo).
//   Gilt ebenso für other-repo. Während des Verschiebens sperrt setThreadMoving neue Läufe.
// - same-repo: Ziel ist dasselbe Repo → `git worktree move` nach <dataDir>/worktrees/<ziel>/<thread>; Branch bleibt.
// - other-repo: anderes Repo → nur wenn der Worktree weder uncommittete Änderungen noch eigene Commits hat.
//   Der Worktree wird nicht angefasst (er erscheint danach im Speicher des Quellprojekts als verwaist).
//   Sonst Abbruch mit Meldung – nie stiller Datenverlust, nie wird im Projektordner etwas gelöscht.
// Mit dem Thread wandern: Nachrichten des Threads, Entscheidungen, Routing-Entscheidungen, Ereignisse (damit die
// Kosten), Artefakte (Dateien bleiben, wo sie sind; ihr Pfad ist relativ zum Artefaktordner und bleibt gültig).
// Harness-Sitzungen werden gelöscht, weil sich der Arbeitsordner ändert – der nächste Lauf bekommt den Verlauf
// als Zusammenfassung (wie bei einem Harness-Wechsel).
import { existsSync, mkdirSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { ThreadMoveMode, ThreadMoveResult, ThreadMoveTarget } from '@shared/api/project-tools'
import type { Project, Thread } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { git } from '../review/git'
import { isThreadActive, setThreadMoving } from '../threads/manager'
import { isInbox, scratchDir, scratchEntryCount } from '../threads/inbox'
import { prepareWorkdir } from '../threads/worktree'
import { isHull } from '../sync/pieces'
import { closeThreadPty } from '../threads/pty'

const RUNNING = new Set(['running', 'queued'])

const real = (p: string): string => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

export function worktreeRoot(projectId: string, threadId: string): string {
  return join(getCtx().dataDir, 'worktrees', projectId, threadId)
}

/** Gründe, die unabhängig vom Ziel gelten (Lauf, Karte, Ort, Sperre). null = verschiebbar. */
export function threadBlocker(thread: Thread, source: Project): string | null {
  if (isThreadActive(thread.id) || RUNNING.has(thread.status)) return 'Der Thread arbeitet gerade – erst stoppen oder fertig werden lassen.'
  const open = getRepo()
    .listThreadDecisions(thread.id)
    .some((d) => d.status === 'open')
  if (open) return 'Der Thread wartet auf eine Karte – erst beantworten.'
  if ((source.location ?? 'local') !== 'local') return 'Verschieben geht bisher nur bei lokalen Projekten.'
  if (source.lockedByDevice) return `Das Projekt läuft gerade auf ${source.lockedByDevice}.`
  if (thread.lockedByDevice) return `Der Chat läuft gerade auf ${thread.lockedByDevice} – erst zurückholen.`
  return null
}

interface Plan {
  mode: ThreadMoveMode
  note: string
  /** same-repo: alter und neuer Worktree-Ordner, neuer Arbeitsordner (ggf. Unterordner). */
  from?: string
  to?: string
  cwd?: string
  /** Repo, in dem `git worktree move` läuft. */
  repoTop?: string
}

async function commonDir(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return r.ok ? real(r.out.trim()) : null
}

/** Prüft ein Ziel und plant den Umzug. Wirft mit deutscher Begründung, wenn es nicht geht. */
export async function planMove(thread: Thread, source: Project, target: Project): Promise<Plan> {
  if (target.id === source.id) throw new Error('Der Thread ist schon in diesem Projekt.')
  if (target.archived) throw new Error('Zielprojekt ist archiviert.')
  if ((target.location ?? 'local') !== 'local') throw new Error('Zielprojekt ist nicht lokal.')
  if (target.lockedByDevice) throw new Error(`Zielprojekt läuft gerade auf ${target.lockedByDevice}.`)
  if (!existsSync(target.path)) throw new Error('Ordner des Zielprojekts fehlt.')
  const top = await git(target.path, ['rev-parse', '--show-toplevel'])
  if (!top.ok) throw new Error('Zielprojekt ist kein Git-Repo.')
  const targetTop = top.out.trim()
  // Ohne ersten Commit lässt sich im Ziel kein eigener Worktree anlegen – dann nicht verschieben
  if (!(await git(target.path, ['rev-parse', '--verify', '-q', 'HEAD'])).ok) throw new Error('Zielprojekt hat noch keinen Commit – dort kann kein eigener Worktree entstehen.')

  const root = worktreeRoot(source.id, thread.id)
  const hasOwn = existsSync(join(root, '.git'))
  if (!hasOwn) {
    // Chat ohne Projekt: Dateien im Scratch-Ordner wandern nicht mit (kein Git) – ehrlich sagen, wo sie bleiben
    const n = isInbox(source.id) ? scratchEntryCount(thread.id) : 0
    if (n) return { mode: 'plain', note: `Im Zielprojekt wird ein neuer Worktree angelegt. ${n} ${n === 1 ? 'Datei bleibt' : 'Dateien bleiben'} im Chat-Ordner ${scratchDir(thread.id)}.` }
    return { mode: 'plain', note: 'Kein eigener Worktree – im Zielprojekt wird sofort ein neuer angelegt.' }
  }

  const [srcCommon, dstCommon] = await Promise.all([commonDir(root), commonDir(targetTop)])
  if (!srcCommon) throw new Error('Der Worktree des Threads ist kein gültiger Git-Worktree – bitte erst verwerfen.')
  if (srcCommon === dstCommon) {
    const to = worktreeRoot(target.id, thread.id)
    if (existsSync(to)) throw new Error(`Im Zielprojekt gibt es schon einen Ordner ${to}.`)
    const sub = relative(real(targetTop), real(target.path))
    return { mode: 'same-repo', note: 'Gleiches Repo – Worktree und Branch wandern mit.', from: root, to, cwd: sub ? join(to, sub) : to, repoTop: targetTop }
  }

  // Anderes Repo: nichts darf verloren gehen
  const status = await git(root, ['status', '--porcelain', '--untracked-files=all'])
  if (!status.ok) throw new Error('Zustand des Worktrees ließ sich nicht prüfen.')
  const dirty = status.out.split('\n').filter((l) => l.trim()).length
  if (dirty) throw new Error(`Der Worktree hat ${dirty} ungesicherte ${dirty === 1 ? 'Änderung' : 'Änderungen'} im Repo von „${source.name}“ – erst übernehmen, als PR sichern oder verwerfen.`)
  if (thread.branch) {
    const srcHead = await git(source.path, ['rev-parse', 'HEAD'])
    const ahead = srcHead.ok ? await git(root, ['rev-list', '--count', `${srcHead.out.trim()}..HEAD`]) : null
    const n = ahead?.ok ? Number(ahead.out.trim()) : NaN
    if (!Number.isFinite(n)) throw new Error('Commits des Thread-Branches ließen sich nicht prüfen.')
    if (n > 0) throw new Error(`Der Branch ${thread.branch} hat ${n} eigene ${n === 1 ? 'Commit' : 'Commits'} im Repo von „${source.name}“ – erst übernehmen oder als PR sichern.`)
  }
  return { mode: 'other-repo', note: 'Anderes Repo, keine offenen Änderungen – der alte Worktree bleibt liegen (Speicher → verwaist), im Ziel wird sofort ein neuer angelegt.' }
}

export async function moveTargets(threadId: string): Promise<ThreadMoveTarget[]> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error('Thread nicht gefunden')
  const source = repo.getProject(thread.projectId)
  if (!source) throw new Error('Projekt nicht gefunden')
  const general = threadBlocker(thread, source)
  const out: ThreadMoveTarget[] = []
  for (const p of repo.listProjects(false)) {
    if (p.id === source.id || isInbox(p.id) || isHull(repo, p.id)) continue
    const base = { projectId: p.id, name: p.name, color: p.color }
    if (general) {
      out.push({ ...base, blocked: general, mode: null, note: null })
      continue
    }
    try {
      const plan = await planMove(thread, source, p)
      out.push({ ...base, blocked: null, mode: plan.mode, note: plan.note })
    } catch (err) {
      out.push({ ...base, blocked: (err as Error).message, mode: null, note: null })
    }
  }
  return out
}

/** Schreibt den Umzug in die Datenbank (eine Transaktion). */
function moveRows(threadId: string, targetId: string, patch: { worktreePath: string | null; branch: string | null }): void {
  const db = getRepo().db
  db.transaction(() => {
    db.prepare('UPDATE threads SET project_id = ?, worktree_path = ?, branch = ?, session_id = NULL, updated_at = ? WHERE id = ?').run(
      targetId,
      patch.worktreePath,
      patch.branch,
      new Date().toISOString(),
      threadId
    )
    db.prepare('DELETE FROM thread_sessions WHERE thread_id = ?').run(threadId)
    for (const t of ['messages', 'decisions', 'routing_decisions', 'events', 'artifacts']) db.prepare(`UPDATE ${t} SET project_id = ? WHERE thread_id = ?`).run(targetId, threadId)
  })()
}

export async function moveThread(threadId: string, targetProjectId: string): Promise<ThreadMoveResult> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error('Thread nicht gefunden')
  const source = repo.getProject(thread.projectId)
  const target = repo.getProject(targetProjectId)
  if (!source) throw new Error('Projekt nicht gefunden')
  if (!target) throw new Error('Zielprojekt nicht gefunden')
  if (isInbox(target.id)) throw new Error('In „Ohne Projekt“ lässt sich nichts verschieben – Chats entstehen dort neu.')
  if (isHull(repo, target.id)) throw new Error('Zielprojekt nicht gefunden')
  const blocker = threadBlocker(thread, source)
  if (blocker) throw new Error(blocker)
  // Ab hier startet kein Lauf mehr (sendToThread/resumeThread prüfen die Sperre); ein zweites Verschieben wird abgewiesen
  if (isThreadMovingLocal.has(threadId)) throw new Error('Der Thread wird schon verschoben.')
  isThreadMovingLocal.add(threadId)
  setThreadMoving(threadId, true)
  try {
    return await moveThreadLocked(threadId, source, target)
  } finally {
    isThreadMovingLocal.delete(threadId)
    setThreadMoving(threadId, false)
  }
}

const isThreadMovingLocal = new Set<string>()

/** Nach dem Setzen der Sperre erneut prüfen – zwischen Dialog und Klick kann ein Lauf gestartet sein. */
function recheck(threadId: string, source: Project): Thread {
  const fresh = getRepo().getThread(threadId)
  if (!fresh || fresh.projectId !== source.id) throw new Error('Der Thread wurde inzwischen verändert – bitte neu öffnen.')
  const b = threadBlocker(fresh, source)
  if (b) throw new Error(b)
  return fresh
}

async function moveThreadLocked(threadId: string, source: Project, target: Project): Promise<ThreadMoveResult> {
  const repo = getRepo()
  let thread = recheck(threadId, source)
  const plan = await planMove(thread, source, target)
  const notes: string[] = []
  thread = recheck(threadId, source)

  // Offenes Terminal im alten Arbeitsordner zuerst schließen
  closeThreadPty(thread.id)
  let patch: { worktreePath: string | null; branch: string | null } = { worktreePath: null, branch: null }
  if (plan.mode === 'same-repo') {
    mkdirSync(join(getCtx().dataDir, 'worktrees', target.id), { recursive: true })
    const mv = await git(plan.repoTop!, ['worktree', 'move', plan.from!, plan.to!])
    if (!mv.ok) throw new Error(`Worktree ließ sich nicht verschieben: ${mv.err.split('\n')[0]}`)
    patch = { worktreePath: plan.cwd!, branch: thread.branch }
    notes.push(`Worktree nach ${plan.to} verschoben, Branch ${thread.branch ?? '–'} bleibt`)
  } else {
    if (plan.mode === 'other-repo') notes.push(`Alter Worktree bleibt im Repo von „${source.name}“ liegen (verwaist, im Speicher aufräumbar)`)
    if (thread.branch) notes.push(`Branch ${thread.branch} bleibt im Quell-Repo`)
    // Gleich im Ziel einen eigenen Worktree anlegen – sonst liefe der nächste Lauf direkt im Projektordner des Ziels
    const wd = await prepareWorkdir({ projectPath: target.path, dataDir: getCtx().dataDir, projectId: target.id, threadId: thread.id, title: thread.title, location: target.location })
    // Nie still im Projektordner des Ziels arbeiten
    if (wd.kind === 'project') throw new Error(`Im Zielprojekt ließ sich kein eigener Worktree anlegen: ${wd.note}`)
    patch = { worktreePath: wd.path, branch: wd.branch }
    notes.push(`Neuer Worktree im Ziel (Branch ${wd.branch ?? '–'})`)
  }
  if (thread.sessionId) notes.push('Harness-Sitzung neu (Verlauf geht als Zusammenfassung mit)')

  try {
    moveRows(thread.id, target.id, patch)
  } catch (err) {
    // Datenbank unverändert (Transaktion) – den Worktree an seinen alten Platz zurück
    if (plan.mode === 'same-repo') {
      const back = await git(plan.repoTop!, ['worktree', 'move', plan.to!, plan.from!])
      if (!back.ok) {
        console.error('[move-thread] Worktree ließ sich nicht zurückverschieben:', back.err)
        throw new Error(`Verschieben gescheitert; der Worktree liegt jetzt unter ${plan.to} und ließ sich nicht zurückholen.`)
      }
    }
    throw err
  }
  const moved = repo.getThread(thread.id)!
  repo.addEvent('thread.moved', { from: source.id, fromName: source.name, to: target.id, toName: target.name, mode: plan.mode, notes }, target.id, thread.id)
  repo.touchProject(target.id)

  // Statuszeilen in beiden Projekt-Chats
  for (const [pid, text] of [
    [source.id, `Thread „${thread.title}“ nach „${target.name}“ verschoben.`],
    [target.id, `Thread „${thread.title}“ aus „${source.name}“ hierher verschoben${notes.length ? ': ' + notes.join(', ') : ''}.`]
  ] as const) {
    const message = repo.addMessage({ projectId: pid, threadId: null, role: 'system', kind: 'status', content: text, meta: { threadId: thread.id, threadTitle: thread.title, event: 'thread.moved', toProjectId: target.id } })
    emitUi({ type: 'message.created', projectId: pid, threadId: null, message })
  }
  emitUi({ type: 'thread.updated', projectId: source.id, threadId: thread.id })
  emitUi({ type: 'thread.updated', projectId: target.id, threadId: thread.id })
  emitUi({ type: 'project.updated', projectId: source.id })
  emitUi({ type: 'project.updated', projectId: target.id })
  emitUi({ type: 'projects.changed' })
  return { thread: moved, mode: plan.mode, notes }
}

/**
 * Chat ohne Projekt in die Hülle eines einzeln geteilten Chats und zurück (sync/pieces.ts). Beide Seiten sind „ohne
 * Projekt“ (isInbox): der Chat behält seinen Scratch-Ordner, hat weder Git noch Worktree, die Harness-Sitzung bleibt
 * (gleicher Arbeitsordner). Mit wandern dieselben Zeilen wie beim gewöhnlichen Verschieben.
 */
export function moveLooseThread(threadId: string, targetProjectId: string): void {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error('Chat nicht gefunden')
  const source = repo.getProject(thread.projectId)
  if (!source || !repo.getProject(targetProjectId)) throw new Error('Projekt nicht gefunden')
  // Ziel: „Ohne Projekt“ oder die eigene Hülle genau dieses Chats (die zählt erst als „ohne Projekt“, wenn er darin liegt)
  const ownHull = !!repo.db.prepare("SELECT 1 FROM share_pieces WHERE project_id = ? AND kind = 'thread' AND item_id = ?").get(targetProjectId, threadId)
  if (!isInbox(source.id) || !(ownHull || isInbox(targetProjectId))) throw new Error('Einzeln teilen geht nur bei Chats ohne Projekt.')
  if (thread.worktreePath && !real(thread.worktreePath).startsWith(real(scratchDir(thread.id)))) throw new Error('Der Chat arbeitet in einem eigenen Ordner außerhalb seines Chat-Ordners – so lässt er sich nicht einzeln teilen.')
  if (source.id === targetProjectId) return
  const blocker = threadBlocker(thread, source)
  if (blocker) throw new Error(blocker)
  if (isThreadMovingLocal.has(threadId)) throw new Error('Der Thread wird schon verschoben.')
  const db = repo.db
  db.transaction(() => {
    db.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run(targetProjectId, threadId)
    for (const t of ['messages', 'decisions', 'routing_decisions', 'events', 'artifacts']) db.prepare(`UPDATE ${t} SET project_id = ? WHERE thread_id = ?`).run(targetProjectId, threadId)
  })()
  emitUi({ type: 'thread.updated', projectId: source.id, threadId })
  emitUi({ type: 'thread.updated', projectId: targetProjectId, threadId })
  emitUi({ type: 'projects.changed' })
}
