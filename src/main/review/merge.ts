// Apply and discard the thread's changes.
// Apply: preview via `git merge-tree --write-tree` (without touching the project folder), then after confirmation
// build the finished tree as a commit (commit-tree) and bring it via `git merge --ff-only` into the project folder's current branch.
// Never over uncommitted changes in the project folder (open files the thread did not change stay as they are), never force, never push. On conflict everything stays unchanged.
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { MergeMode, MergePreview, MergeResult } from '@shared/api/review'
import type { MessageRole, Project, Thread } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { baseline, diffFiles, resolveThreadWorkdir, ReviewUnavailable, snapshotFor, worktreeRootFor, type ThreadWorkdir } from './diff'
import { git, gitOut, gitOutAt, overlappingPaths, parsePorcelainZ, type GitHost } from './git'
import { workLocationFor } from '../harness/types'
import { targetOf } from '../locations/remote'
import { probeRemoteWorkdir, remoteGitHost } from './remote-git'
import { UPDATE_TIMEOUT_MS, freshen, syncProject, withFolderLock } from '../projects/folder-sync'
import { closeThreadPty } from '../threads/pty'
import { isThreadActive } from '../threads/manager'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

/** Identity only for the preview's temporary (unreferenced) probe commit. */
const PROBE_ENV = { GIT_AUTHOR_NAME: 'Leitstand', GIT_AUTHOR_EMAIL: 'leitstand@localhost', GIT_COMMITTER_NAME: 'Leitstand', GIT_COMMITTER_EMAIL: 'leitstand@localhost' }

const RUNNING = new Set(['running', 'queued'])

/** Event in the project chat (status line referring to the thread). */
export function postChatEvent(projectId: string, threadId: string, threadTitle: string, content: string, meta: Record<string, unknown>, role: MessageRole = 'system'): void {
  const repo = getRepo()
  const message = repo.addMessage({ projectId, threadId: null, role, kind: 'status', content, meta: { threadId, threadTitle, ...meta } })
  emitUi({ type: 'message.created', projectId, threadId: null, message })
}

/** `git merge-tree --write-tree --name-only`: tree and conflict files. */
export function parseMergeTree(out: string, code: number): { tree: string | null; conflicts: string[] } {
  const lines = out.split('\n')
  const tree = /^[0-9a-f]{40,64}$/.test(lines[0]?.trim() ?? '') ? lines[0].trim() : null
  if (code === 0) return { tree, conflicts: [] }
  const conflicts: string[] = []
  for (const l of lines.slice(1)) {
    if (!l.trim()) break // hint texts follow after that
    if (!conflicts.includes(l)) conflicts.push(l)
  }
  return { tree, conflicts }
}

async function mergeTree(host: GitHost, repoTop: string, ours: string, theirs: string): Promise<{ tree: string | null; conflicts: string[] }> {
  const r = await host.run(repoTop, ['merge-tree', '--write-tree', '--name-only', '--no-messages', ours, theirs])
  if (r.code !== 0 && r.code !== 1) throw new Error(t('Conflict check failed: {error}', { error: r.err.split('\n')[0] }))
  return parseMergeTree(r.out, r.code)
}

interface Prepared {
  wd: ThreadWorkdir
  preview: MergePreview
  projectHead: string | null
  /** Commit the result builds on: projectHead, or the newer remote state the folder only lacks. */
  onto: string | null
  /** Last commit of the thread branch. */
  tip: string | null
  needsMerge: boolean
  /** Source for the merge (thread branch, with uncommitted changes a probe commit on top of it). */
  source: string | null
  tree: string | null
}

async function prepare(threadId: string): Promise<Prepared | { unavailable: string }> {
  let wd: ThreadWorkdir
  try {
    wd = await resolveThreadWorkdir(threadId)
  } catch (err) {
    if (err instanceof ReviewUnavailable) return { unavailable: err.message }
    throw err
  }
  const preview: MergePreview = {
    ok: false,
    blocker: null,
    projectPath: wd.project.path,
    targetBranch: null,
    branch: wd.branch,
    files: [],
    conflicts: [],
    dirtyFiles: [],
    worktreeUncommitted: 0,
    commits: 0
  }
  const out: Prepared = { wd, preview, projectHead: null, onto: null, tip: null, needsMerge: false, source: null, tree: null }
  const block = (msg: string) => ((preview.blocker = msg), out)

  const h = wd.host
  const [status, target, snap, projectHead] = await Promise.all([
    gitOutAt(h, wd.repoTop, ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all']),
    h.run(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD']),
    snapshotFor(wd),
    gitOutAt(h, wd.repoTop, ['rev-parse', 'HEAD'])
  ])
  preview.targetBranch = target.ok ? target.out.trim() : null
  preview.worktreeUncommitted = snap.dirtyFiles.length
  out.projectHead = projectHead
  const { base, needsMerge, ...line } = await baseline(wd, snap.tip)
  const onto = line.onto ?? projectHead
  Object.assign(out, { onto, needsMerge, tip: snap.tip })
  const [files, count] = await Promise.all([diffFiles(wd.root, base, snap.tree, h), gitOutAt(h, wd.root, ['rev-list', '--count', `${base}..${snap.tip}`])])
  preview.files = files
  preview.commits = Number(count) || 0

  if (RUNNING.has(wd.thread.status) || isThreadActive(wd.thread.id)) return block(t('The thread is still working – merge after the run.'))
  if (!preview.targetBranch) return block(t('No branch is checked out in the project folder (detached HEAD).'))
  if (preview.targetBranch === wd.branch) return block(t('The thread branch itself is checked out in the project folder.'))
  if (!preview.files.length) return block(t('No changes compared to the project.'))

  // Probe commit for uncommitted worktree changes: only an object, no ref is changed
  out.source = snap.dirtyFiles.length ? await gitOutAt(h, wd.root, ['commit-tree', snap.tree, '-p', snap.tip, '-m', 'Leitstand-Probe'], PROBE_ENV) : snap.tip
  const mt = await mergeTree(h, wd.repoTop, onto, out.source)
  preview.conflicts = mt.conflicts
  out.tree = mt.tree
  if (mt.conflicts.length && onto !== projectHead)
    return block(t('Conflict with newer changes that are pushed but not in the project folder yet – merge the remote branch into the thread first.'))
  if (mt.conflicts.length) return block(tn(mt.conflicts.length, 'Conflict in {count} file – cannot merge.', 'Conflict in {count} files – cannot merge.'))
  // Result equals the project state (e.g. already applied after a squash): no empty commit
  if (mt.tree === (await gitOutAt(h, wd.repoTop, ['rev-parse', `${projectHead}^{tree}`]))) return block(t('The changes are already in the project.'))
  // Open changes in the project folder only matter where the merge would write; everything else stays as it is
  const changed = (await gitOutAt(h, wd.repoTop, ['diff-tree', '-r', '-z', '--name-only', '--no-renames', projectHead, mt.tree!])).split('\0').filter(Boolean)
  preview.dirtyFiles = overlappingPaths(parsePorcelainZ(status), changed)
  if (preview.dirtyFiles.length)
    return block(tn(preview.dirtyFiles.length, 'The project folder has uncommitted changes in {count} file that this thread also changes. Commit or stash it first, then merge.', 'The project folder has uncommitted changes in {count} files that this thread also changes. Commit or stash them first, then merge.'))
  preview.ok = true
  return out
}

/** Local project: get the newest state first. Applying on top of an old one would drift apart from the remote. */
async function freshenFor(threadId: string, minGapMs?: number): Promise<void> {
  const thread = getRepo().getThread(threadId)
  const project = thread && getRepo().getProject(thread.projectId)
  if (project && !project.lockedByDevice && !(project.location ?? 'local').startsWith('ssh:')) await freshen(project.path, minGapMs)
}

export async function mergePreview(threadId: string): Promise<MergePreview> {
  await freshenFor(threadId)
  const p = await prepare(threadId)
  if ('unavailable' in p) {
    const t = getRepo().getThread(threadId)
    const project = t ? getRepo().getProject(t.projectId) : null
    return { ok: false, blocker: p.unavailable, projectPath: project?.path ?? '', targetBranch: null, branch: t?.branch ?? null, files: [], conflicts: [], dirtyFiles: [], worktreeUncommitted: 0, commits: 0 }
  }
  return p.preview
}

/** Record uncommitted changes in the worktree as a commit on the thread branch (this branch only). */
export async function commitWorktreeChanges(wd: ThreadWorkdir): Promise<boolean> {
  const h = wd.host
  const status = parsePorcelainZ(await gitOutAt(h, wd.root, ['status', '--porcelain', '-z', '--untracked-files=all']))
  if (!status.length) return false
  await gitOutAt(h, wd.root, ['add', '-A', '--', '.'])
  // Helper commit without hooks: the worktree often lacks node_modules (husky/lint-staged), auto-fix hooks would change the state after the preview
  const r = await h.run(wd.root, ['commit', '-q', '--no-verify', '-m', `${PRODUCT_NAME}: open changes from thread “${wd.thread.title}”`])
  if (!r.ok) throw new Error(t('Could not commit the open changes in the worktree: {error}', { error: r.err.split('\n').slice(0, 3).join(' ') }))
  return true
}

export async function mergeThread(threadId: string, mode: MergeMode, message?: string): Promise<MergeResult> {
  if (mode !== 'merge' && mode !== 'squash') throw new Error(t('Unknown merge mode'))
  const before = getRepo().getThread(threadId)
  await freshenFor(threadId, 5_000)
  const first = await prepare(threadId)
  // The update just brought the thread's own, already pushed changes into the folder (review/arrived.ts)
  const now = getRepo().getThread(threadId)
  if (before?.status === 'review' && now?.status === 'done' && !('unavailable' in first)) return { ok: true, commit: first.projectHead, conflicts: [], message: now.stepText ?? '' }
  if ('unavailable' in first) return { ok: false, commit: null, conflicts: [], message: first.unavailable }
  if (!first.preview.ok) return { ok: false, commit: null, conflicts: first.preview.conflicts, dirtyFiles: first.preview.dirtyFiles, message: first.preview.blocker ?? t('Cannot merge') }
  if (mode === 'squash' && first.needsMerge) return { ok: false, commit: null, conflicts: [], message: needsMergeText() }
  const res = await withFolderLock(first.wd.repoTop, () => applyThread(threadId, first.wd, mode, message))
  // The hint about the folder may have changed
  if (res.ok) void syncProject(first.wd.project.id, { minGapMs: Infinity }).catch(() => undefined)
  return res
}

/** A squash would duplicate the pushed commits, and a merge commit is only made if the user chose one. */
const needsMergeText = (): string => t('The project folder has commits of its own and lacks newer pushed ones that this thread builds on. Nothing was changed – choose “Merge” to combine both.')

async function applyThread(threadId: string, wd: ThreadWorkdir, mode: MergeMode, message?: string): Promise<MergeResult> {
  await commitWorktreeChanges(wd)
  // Check again after recording (the project folder might have changed in the meantime)
  const p = await prepare(threadId)
  if ('unavailable' in p) return { ok: false, commit: null, conflicts: [], message: p.unavailable }
  if (!p.preview.ok || !p.tree || !p.projectHead || !p.onto || !p.source) return { ok: false, commit: null, conflicts: p.preview.conflicts, dirtyFiles: p.preview.dirtyFiles, message: p.preview.blocker ?? t('Cannot merge') }

  if (mode === 'squash' && p.needsMerge) return { ok: false, commit: null, conflicts: [], message: needsMergeText() }
  const title = wd.thread.title
  const msg = (message?.trim() || (mode === 'squash' ? title : `Merge thread “${title}” (${wd.branch})`)) + `\n\n${PRODUCT_NAME} thread ${wd.thread.id}, branch ${wd.branch}`
  const parents = mode === 'merge' ? ['-p', p.onto, '-p', p.source] : ['-p', p.onto]
  // Everything is already pushed and the folder only lacks it: no commit of its own, just move forward
  const pushed = p.onto !== p.projectHead && p.tree === (await gitOutAt(wd.host, wd.repoTop, ['rev-parse', `${p.onto}^{tree}`]))
  const commit = pushed ? p.onto : await gitOutAt(wd.host, wd.repoTop, ['commit-tree', p.tree, ...parents, '-m', msg])
  // Fast-forward only: fails without changes if the project folder has moved in the meantime or an ignored file is in the way
  const ff = await wd.host.run(wd.repoTop, ['merge', '--ff-only', '--no-overwrite-ignore', '-q', commit], undefined, UPDATE_TIMEOUT_MS)
  if (!ff.ok) return { ok: false, commit: null, conflicts: [], message: t('Project folder unchanged – cannot fast-forward: {error}', { error: ff.err.split('\n')[0] }) }
  const head = await gitOutAt(wd.host, wd.repoTop, ['rev-parse', 'HEAD'])
  if (head !== commit) return { ok: false, commit: null, conflicts: [], message: t('Unexpected state after merging – please check the project folder.') }

  const repo = getRepo()
  const target = p.preview.targetBranch
  repo.addEvent('thread.merged', { mode, target, commit, tip: p.tip, branch: wd.branch, files: p.preview.files.length, ...(wd.host.location ? { location: wd.host.location } : {}) }, wd.project.id, wd.thread.id)
  const th = repo.updateThread(wd.thread.id, { status: 'done', stepText: t('Merged into {target}', { target }) })
  emitUi({ type: 'thread.updated', projectId: th.projectId, threadId: th.id })
  postChatEvent(
    wd.project.id,
    wd.thread.id,
    title,
    wd.remote
      ? tn(p.preview.files.length, 'Merged changes from “{title}”: {count} file via {mode} into {target} on {host} ({commit}).', 'Merged changes from “{title}”: {count} files via {mode} into {target} on {host} ({commit}).', { title, mode: mode === 'squash' ? 'Squash' : 'Merge', target, host: wd.remote.host, commit: commit.slice(0, 8) })
      : tn(p.preview.files.length, 'Merged changes from “{title}”: {count} file via {mode} into {target} ({commit}).', 'Merged changes from “{title}”: {count} files via {mode} into {target} ({commit}).', { title, mode: mode === 'squash' ? 'Squash' : 'Merge', target, commit: commit.slice(0, 8) }),
    { event: 'thread.merged', commit, target, mode }
  )
  return { ok: true, commit, conflicts: [], message: t('Merged into {target}', { target }) }
}

const real = (p: string) => {
  try {
    return realpathSync(p)
  } catch {
    return resolve(p)
  }
}

/**
 * Files the thread changed that aren't in the project yet (local worktree); 0 also when everything has been applied.
 * null = could not be determined, e.g. because the project folder is missing.
 */
export async function unappliedFiles(threadId: string): Promise<number | null> {
  try {
    const wd = await resolveThreadWorkdir(threadId)
    const h = wd.host
    const [snap, head] = await Promise.all([snapshotFor(wd), gitOutAt(h, wd.repoTop, ['rev-parse', 'HEAD'])])
    const files = await diffFiles(wd.root, (await baseline(wd, snap.tip)).base, snap.tree, h)
    if (!files.length) return 0
    // Applied as a squash: the thread's commits aren't in the project, but their content is
    const source = snap.dirtyFiles.length ? await gitOutAt(h, wd.root, ['commit-tree', snap.tree, '-p', snap.tip, '-m', 'Leitstand-Probe'], PROBE_ENV) : snap.tip
    const { tree } = await mergeTree(h, wd.repoTop, head, source)
    return tree === (await gitOutAt(h, wd.repoTop, ['rev-parse', `${head}^{tree}`])) ? 0 : files.length
  } catch (err) {
    console.warn('[review] Open changes not determined:', err instanceof Error ? err.message : err)
    return null
  }
}

/** Remove the worktree and delete this thread's leitstand/* branch; thread set to done (discarded). */
export async function discardThread(threadId: string): Promise<void> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error(t('Thread not found'))
  if (RUNNING.has(thread.status) || isThreadActive(thread.id)) throw new Error(t('The thread is still working – stop it first, then discard.'))
  const project = repo.getProject(thread.projectId)
  if (!project) throw new Error(t('Project not found'))
  const notes = await removeThreadWorktree(project, thread)
  const branch = thread.branch

  repo.addEvent('thread.discarded', { branch, notes }, project.id, thread.id)
  const th = repo.updateThread(thread.id, { status: 'done', stepText: t('Discarded') })
  emitUi({ type: 'thread.updated', projectId: th.projectId, threadId: th.id })
  postChatEvent(project.id, thread.id, thread.title, notes.length ? t('Thread “{title}” discarded: {notes}.', { title: thread.title, notes: notes.join(', ') }) : t('Thread “{title}” discarded.', { title: thread.title }), { event: 'thread.discarded', branch })
}

/** Remove the thread's own worktree and leitstand/* branch, including everything uncommitted. Returns what happened, for the status line. */
export async function removeThreadWorktree(project: Project, thread: Thread): Promise<string[]> {
  const notes: string[] = []
  // End an open terminal in the worktree first, otherwise the shell hangs in a deleted folder
  closeThreadPty(thread.id)
  const root = worktreeRootFor(project.id, thread.id)
  const branch = thread.branch
  const local = (project.location ?? 'local') === 'local'
  if (local && existsSync(project.path)) {
    const top = await git(project.path, ['rev-parse', '--show-toplevel'])
    if (top.ok) {
      const repoTop = top.out.trim()
      if (existsSync(root)) {
        // Only remove if git really knows the folder as a (secondary) worktree of this repo – never the project folder
        const list = await gitOut(repoTop, ['worktree', 'list', '--porcelain'])
        const paths = list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => real(l.slice(9)))
        const isMain = paths[0] === real(root)
        if (!isMain && paths.includes(real(root)) && real(root) !== real(repoTop) && real(root) !== real(project.path)) {
          const rm = await git(repoTop, ['worktree', 'remove', '--force', root])
          if (!rm.ok) throw new Error(t('Could not remove the worktree: {error}', { error: rm.err.split('\n')[0] }))
          notes.push('Worktree entfernt')
        } else notes.push(t('Worktree not registered as a worktree of the repo – left alone'))
      }
      if (branch && branch.startsWith('leitstand/')) {
        const exists = await git(repoTop, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
        if (exists.ok) {
          const del = await git(repoTop, ['branch', '-D', '--', branch])
          if (!del.ok) throw new Error(t('Could not delete branch {branch}: {error}', { branch, error: del.err.split('\n')[0] }))
          notes.push(t('Branch {branch} deleted', { branch }))
        }
      }
    }
  } else if (!local) notes.push(...(await discardRemote(project.location ?? '', project.path, thread.worktreePath, thread.id, branch)))
  if (local && !existsSync(join(root, '.git')) && !notes.length) notes.push(t('no worktree of its own'))
  return notes
}

/**
 * SSH: remove the worktree at the target (only <repo>.leitstand-worktrees/<threadId>, only if git knows it as a secondary
 * worktree) and delete the own leitstand/* branch. Docker: touch nothing.
 */
async function discardRemote(location: string, projectPath: string, worktreePath: string | null, threadId: string, branch: string | null): Promise<string[]> {
  let target = null
  try {
    target = targetOf(workLocationFor(location, projectPath))
  } catch {
    target = null
  }
  if (!target || target.kind !== 'ssh') return [t('Location is not local – worktree and branch stay on the target')]
  const notes: string[] = []
  const host: GitHost = remoteGitHost(target)
  const p = await probeRemoteWorkdir(target, projectPath, worktreePath, threadId, branch ?? '')
  if (p.state === 'unreachable') throw new Error(t('{host} is not reachable – nothing discarded ({reason}).', { host: target.host, reason: p.detail ?? t('unknown') }))
  if (!p.repoTop) return [t('The project folder on {host} is not a Git repo – nothing touched', { host: target.host })]
  if ((p.state === 'ok' || p.state === 'wrongbranch') && p.root && p.root !== p.repoTop) {
    const list = await gitOutAt(host, p.repoTop, ['worktree', 'list', '--porcelain'])
    const paths = list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
    if (paths[0] !== p.root && paths.includes(p.root)) {
      const rm = await host.run(p.repoTop, ['worktree', 'remove', '--force', p.root])
      if (!rm.ok) throw new Error(t('Could not remove the worktree on {host}: {error}', { host: target.host, error: rm.err.split('\n')[0] }))
      notes.push(t('Worktree on {host} removed', { host: target.host }))
    } else notes.push(t('Worktree on {host} not registered as a worktree of the repo – left alone', { host: target.host }))
  } else if (p.state === 'foreign') notes.push(t('Worktree on {host} does not belong to this thread – left alone', { host: target.host }))
  if (branch && branch.startsWith('leitstand/')) {
    const exists = await host.run(p.repoTop, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    if (exists.ok) {
      const del = await host.run(p.repoTop, ['branch', '-D', '--', branch])
      if (!del.ok) throw new Error(t('Could not delete branch {branch} on {host}: {error}', { branch, host: target.host, error: del.err.split('\n')[0] }))
      notes.push(t('Branch {branch} on {host} deleted', { branch, host: target.host }))
    }
  }
  if (!notes.length) notes.push(t('no worktree of its own on {host}', { host: target.host }))
  return notes
}
