// Move a thread into another project.
//
// Rules: only if the thread is not running (no active run, status not running/queued) and is not waiting on a card;
// both projects local and not on another device; the target folder is a Git repo.
// Worktree and branch are tied to the source repo, hence three cases (ThreadMoveMode):
// - plain: no own worktree (anymore). A new own worktree is created in the target right away (the old branch stays in the source repo).
//   Applies likewise to other-repo. While moving, setThreadMoving blocks new runs.
// - same-repo: the target is the same repo → `git worktree move` to <dataDir>/worktrees/<target>/<thread>; branch stays.
// - other-repo: different repo → only if the worktree has neither uncommitted changes nor own commits.
//   The worktree is not touched (it then shows up as orphaned in the source project's storage).
//   Otherwise abort with a message – never silent data loss, nothing is ever deleted in the project folder.
// Moving along with the thread: the thread's messages, decisions, routing decisions, events (so that the
// costs move too), artifacts (files stay where they are; their path is relative to the artifact folder and stays valid).
// Harness sessions are deleted because the working folder changes – the next run gets the history
// as a summary (as with a harness switch).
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
import { t, tn } from '@shared/i18n'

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

/** Reasons that apply regardless of the target (run, card, location, lock). null = movable. */
export function threadBlocker(thread: Thread, source: Project): string | null {
  if (isThreadActive(thread.id) || RUNNING.has(thread.status)) return t('The thread is working right now – stop it or let it finish first.')
  const open = getRepo()
    .listThreadDecisions(thread.id)
    .some((d) => d.status === 'open')
  if (open) return t('The thread is waiting on a card – answer it first.')
  if ((source.location ?? 'local') !== 'local') return t('Moving only works for local projects so far.')
  if (source.lockedByDevice) return t('The project is running on {device} right now.', { device: source.lockedByDevice })
  if (thread.lockedByDevice) return t('The chat is running on {device} right now – bring it back first.', { device: thread.lockedByDevice })
  return null
}

interface Plan {
  mode: ThreadMoveMode
  note: string
  /** same-repo: old and new worktree folder, new working folder (possibly a subfolder). */
  from?: string
  to?: string
  cwd?: string
  /** Repo in which `git worktree move` runs. */
  repoTop?: string
}

async function commonDir(cwd: string): Promise<string | null> {
  const r = await git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir'])
  return r.ok ? real(r.out.trim()) : null
}

/** Checks a target and plans the move. Throws with a German reason if it is not possible. */
export async function planMove(thread: Thread, source: Project, target: Project): Promise<Plan> {
  if (target.id === source.id) throw new Error(t('The thread is already in this project.'))
  if (target.archived) throw new Error(t('The target project is archived.'))
  if ((target.location ?? 'local') !== 'local') throw new Error(t('The target project is not local.'))
  if (target.lockedByDevice) throw new Error(t('The target project is running on {device} right now.', { device: target.lockedByDevice }))
  if (!existsSync(target.path)) throw new Error(t('The target project folder is missing.'))
  const top = await git(target.path, ['rev-parse', '--show-toplevel'])
  if (!top.ok) throw new Error(t('The target project is not a Git repo.'))
  const targetTop = top.out.trim()
  // Without a first commit no own worktree can be created in the target – then do not move
  if (!(await git(target.path, ['rev-parse', '--verify', '-q', 'HEAD'])).ok) throw new Error(t('The target project has no commit yet – no worktree can be created there.'))

  const root = worktreeRoot(source.id, thread.id)
  const hasOwn = existsSync(join(root, '.git'))
  if (!hasOwn) {
    // Chat without a project: files in the scratch folder do not move along (no Git) – say honestly where they stay
    const n = isInbox(source.id) ? scratchEntryCount(thread.id) : 0
    if (n) return { mode: 'plain', note: tn(n, 'A new worktree is created in the target project. {count} file stays in the chat folder {path}.', 'A new worktree is created in the target project. {count} files stay in the chat folder {path}.', { path: scratchDir(thread.id) }) }
    return { mode: 'plain', note: t('No worktree of its own – a new one is created in the target project right away.') }
  }

  const [srcCommon, dstCommon] = await Promise.all([commonDir(root), commonDir(targetTop)])
  if (!srcCommon) throw new Error(t('The thread’s worktree is not a valid Git worktree – please discard it first.'))
  if (srcCommon === dstCommon) {
    const to = worktreeRoot(target.id, thread.id)
    if (existsSync(to)) throw new Error(t('The target project already has a folder {path}.', { path: to }))
    const sub = relative(real(targetTop), real(target.path))
    return { mode: 'same-repo', note: t('Same repo – worktree and branch move along.'), from: root, to, cwd: sub ? join(to, sub) : to, repoTop: targetTop }
  }

  // Different repo: nothing may be lost
  const status = await git(root, ['status', '--porcelain', '--untracked-files=all'])
  if (!status.ok) throw new Error(t('Could not check the state of the worktree.'))
  const dirty = status.out.split('\n').filter((l) => l.trim()).length
  if (dirty) throw new Error(tn(dirty, 'The worktree has {count} unsaved change in the repo of “{project}” – merge it, save it as a PR or discard it first.', 'The worktree has {count} unsaved changes in the repo of “{project}” – merge them, save them as a PR or discard them first.', { project: source.name }))
  if (thread.branch) {
    const srcHead = await git(source.path, ['rev-parse', 'HEAD'])
    // Already pushed commits are safe too, even if the project folder does not have them yet
    const upstream = await git(source.path, ['rev-parse', '--verify', '--quiet', '@{upstream}'])
    const known = [srcHead, upstream].filter((r) => r.ok).map((r) => r.out.trim())
    const ahead = srcHead.ok ? await git(root, ['rev-list', '--count', 'HEAD', '--not', ...known]) : null
    const n = ahead?.ok ? Number(ahead.out.trim()) : NaN
    if (!Number.isFinite(n)) throw new Error(t('Could not check the commits of the thread branch.'))
    if (n > 0) throw new Error(tn(n, 'Branch {branch} has {count} commit of its own in the repo of “{project}” – merge it or save it as a PR first.', 'Branch {branch} has {count} commits of its own in the repo of “{project}” – merge them or save them as a PR first.', { branch: thread.branch, project: source.name }))
  }
  return { mode: 'other-repo', note: t('Different repo, no open changes – the old worktree stays (Storage → orphaned), a new one is created in the target right away.') }
}

export async function moveTargets(threadId: string): Promise<ThreadMoveTarget[]> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error(t('Thread not found'))
  const source = repo.getProject(thread.projectId)
  if (!source) throw new Error(t('Project not found'))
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

/** Writes the move into the database (one transaction). */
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
  if (!thread) throw new Error(t('Thread not found'))
  const source = repo.getProject(thread.projectId)
  const target = repo.getProject(targetProjectId)
  if (!source) throw new Error(t('Project not found'))
  if (!target) throw new Error(t('Target project not found'))
  if (isInbox(target.id)) throw new Error(t('Nothing can be moved into “No project” – chats are started there fresh.'))
  if (isHull(repo, target.id)) throw new Error(t('Target project not found'))
  const blocker = threadBlocker(thread, source)
  if (blocker) throw new Error(blocker)
  // From here on no run starts anymore (sendToThread/resumeThread check the lock); a second move is rejected
  if (isThreadMovingLocal.has(threadId)) throw new Error(t('The thread is already being moved.'))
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

/** Check again after setting the lock – a run may have started between the dialog and the click. */
function recheck(threadId: string, source: Project): Thread {
  const fresh = getRepo().getThread(threadId)
  if (!fresh || fresh.projectId !== source.id) throw new Error(t('The thread has changed in the meantime – please reopen it.'))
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

  // Close an open terminal in the old working folder first
  closeThreadPty(thread.id)
  let patch: { worktreePath: string | null; branch: string | null } = { worktreePath: null, branch: null }
  if (plan.mode === 'same-repo') {
    mkdirSync(join(getCtx().dataDir, 'worktrees', target.id), { recursive: true })
    const mv = await git(plan.repoTop!, ['worktree', 'move', plan.from!, plan.to!])
    if (!mv.ok) throw new Error(t('Could not move the worktree: {error}', { error: mv.err.split('\n')[0] }))
    patch = { worktreePath: plan.cwd!, branch: thread.branch }
    notes.push(t('Worktree moved to {path}, branch {branch} stays', { path: plan.to, branch: thread.branch ?? '–' }))
  } else {
    if (plan.mode === 'other-repo') notes.push(t('The old worktree stays in the repo of “{project}” (orphaned, can be cleaned up in Storage)', { project: source.name }))
    if (thread.branch) notes.push(t('Branch {branch} stays in the source repo', { branch: thread.branch }))
    // Create an own worktree in the target right away – otherwise the next run would run directly in the target's project folder
    const wd = await prepareWorkdir({ projectPath: target.path, dataDir: getCtx().dataDir, projectId: target.id, threadId: thread.id, title: thread.title, location: target.location })
    // Never silently work in the target's project folder
    if (wd.kind === 'project') throw new Error(t('Could not create a worktree in the target project: {reason}', { reason: wd.note }))
    patch = { worktreePath: wd.path, branch: wd.branch }
    notes.push(t('New worktree in the target (branch {branch})', { branch: wd.branch ?? '–' }))
  }
  if (thread.sessionId) notes.push(t('New harness session (the history comes along as a summary)'))

  try {
    moveRows(thread.id, target.id, patch)
  } catch (err) {
    // Database unchanged (transaction) – move the worktree back to its old place
    if (plan.mode === 'same-repo') {
      const back = await git(plan.repoTop!, ['worktree', 'move', plan.to!, plan.from!])
      if (!back.ok) {
        console.error('[move-thread] could not move the worktree back:', back.err)
        throw new Error(t('Moving failed; the worktree is now at {path} and could not be moved back.', { path: plan.to }))
      }
    }
    throw err
  }
  const moved = repo.getThread(thread.id)!
  repo.addEvent('thread.moved', { from: source.id, fromName: source.name, to: target.id, toName: target.name, mode: plan.mode, notes }, target.id, thread.id)
  repo.touchProject(target.id)

  // Status lines in both project chats
  for (const [pid, text] of [
    [source.id, t('Thread “{title}” moved to “{project}”.', { title: thread.title, project: target.name })],
    [target.id, notes.length ? t('Thread “{title}” moved here from “{project}”: {notes}.', { title: thread.title, project: source.name, notes: notes.join(', ') }) : t('Thread “{title}” moved here from “{project}”.', { title: thread.title, project: source.name })]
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
 * Chat without a project into the shell of an individually shared chat and back (sync/pieces.ts). Both sides are "without
 * a project" (isInbox): the chat keeps its scratch folder, has neither Git nor a worktree, the harness session stays
 * (same working folder). The same rows move along as with an ordinary move.
 */
export function moveLooseThread(threadId: string, targetProjectId: string): void {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error(t('Chat not found'))
  const source = repo.getProject(thread.projectId)
  if (!source || !repo.getProject(targetProjectId)) throw new Error(t('Project not found'))
  // Target: 'Ohne Projekt' or the own shell of exactly this chat (which only counts as "without a project" while the chat is in it)
  const ownHull = !!repo.db.prepare("SELECT 1 FROM share_pieces WHERE project_id = ? AND kind = 'thread' AND item_id = ?").get(targetProjectId, threadId)
  if (!isInbox(source.id) || !(ownHull || isInbox(targetProjectId))) throw new Error(t('Sharing on its own only works for chats without a project.'))
  if (thread.worktreePath && !real(thread.worktreePath).startsWith(real(scratchDir(thread.id)))) throw new Error(t('The chat works in its own folder outside its chat folder – so it cannot be shared on its own.'))
  if (source.id === targetProjectId) return
  const blocker = threadBlocker(thread, source)
  if (blocker) throw new Error(blocker)
  if (isThreadMovingLocal.has(threadId)) throw new Error(t('The thread is already being moved.'))
  const db = repo.db
  db.transaction(() => {
    db.prepare('UPDATE threads SET project_id = ? WHERE id = ?').run(targetProjectId, threadId)
    for (const t of ['messages', 'decisions', 'routing_decisions', 'events', 'artifacts']) db.prepare(`UPDATE ${t} SET project_id = ? WHERE thread_id = ?`).run(targetProjectId, threadId)
  })()
  emitUi({ type: 'thread.updated', projectId: source.id, threadId })
  emitUi({ type: 'thread.updated', projectId: targetProjectId, threadId })
  emitUi({ type: 'projects.changed' })
}
