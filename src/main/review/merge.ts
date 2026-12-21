// Übernehmen und Verwerfen der Thread-Änderungen.
// Übernehmen: Vorschau per `git merge-tree --write-tree` (ohne den Projektordner anzufassen), dann nach Bestätigung
// den fertigen Baum als Commit bauen (commit-tree) und per `git merge --ff-only` in den aktuellen Branch des Projektordners.
// Nie bei uncommitteten Änderungen im Projektordner, nie force, nie push. Bei Konflikt bleibt alles unverändert.
import { existsSync, realpathSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { MergeMode, MergePreview, MergeResult } from '@shared/api/review'
import type { MessageRole } from '@shared/types'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { baseCommit, diffFiles, resolveThreadWorkdir, ReviewUnavailable, snapshotFor, worktreeRootFor, type ThreadWorkdir } from './diff'
import { git, gitOut, gitOutAt, parsePorcelainZ, type GitHost } from './git'
import { workLocationFor } from '../harness/types'
import { targetOf } from '../locations/remote'
import { probeRemoteWorkdir, remoteGitHost } from './remote-git'
import { closeThreadPty } from '../threads/pty'
import { isThreadActive } from '../threads/manager'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'

/** Identität nur für den vorläufigen (nicht referenzierten) Probe-Commit der Vorschau. */
const PROBE_ENV = { GIT_AUTHOR_NAME: 'Leitstand', GIT_AUTHOR_EMAIL: 'leitstand@localhost', GIT_COMMITTER_NAME: 'Leitstand', GIT_COMMITTER_EMAIL: 'leitstand@localhost' }

const RUNNING = new Set(['running', 'queued'])

/** Ereignis im Projekt-Chat (Statuszeile mit Thread-Bezug). */
export function postChatEvent(projectId: string, threadId: string, threadTitle: string, content: string, meta: Record<string, unknown>, role: MessageRole = 'system'): void {
  const repo = getRepo()
  const message = repo.addMessage({ projectId, threadId: null, role, kind: 'status', content, meta: { threadId, threadTitle, ...meta } })
  emitUi({ type: 'message.created', projectId, threadId: null, message })
}

/** `git merge-tree --write-tree --name-only`: Baum und Konfliktdateien. */
export function parseMergeTree(out: string, code: number): { tree: string | null; conflicts: string[] } {
  const lines = out.split('\n')
  const tree = /^[0-9a-f]{40,64}$/.test(lines[0]?.trim() ?? '') ? lines[0].trim() : null
  if (code === 0) return { tree, conflicts: [] }
  const conflicts: string[] = []
  for (const l of lines.slice(1)) {
    if (!l.trim()) break // danach folgen Hinweistexte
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
  /** Quelle für den Merge (Thread-Branch, bei uncommitteten Änderungen ein Probe-Commit darauf). */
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
  const out: Prepared = { wd, preview, projectHead: null, source: null, tree: null }
  const block = (msg: string) => ((preview.blocker = msg), out)

  const h = wd.host
  const [status, target, snap, projectHead] = await Promise.all([
    gitOutAt(h, wd.repoTop, ['status', '--porcelain', '-z', '--untracked-files=all']),
    h.run(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD']),
    snapshotFor(wd),
    gitOutAt(h, wd.repoTop, ['rev-parse', 'HEAD'])
  ])
  preview.dirtyFiles = parsePorcelainZ(status)
  preview.targetBranch = target.ok ? target.out.trim() : null
  preview.worktreeUncommitted = snap.dirtyFiles.length
  out.projectHead = projectHead
  const base = await baseCommit(wd.repoTop, snap.tip, h)
  const [files, count] = await Promise.all([diffFiles(wd.root, base, snap.tree, h), gitOutAt(h, wd.root, ['rev-list', '--count', `${base}..${snap.tip}`])])
  preview.files = files
  preview.commits = Number(count) || 0

  if (RUNNING.has(wd.thread.status) || isThreadActive(wd.thread.id)) return block(t('The thread is still working – merge after the run.'))
  if (!preview.targetBranch) return block(t('No branch is checked out in the project folder (detached HEAD).'))
  if (preview.targetBranch === wd.branch) return block(t('The thread branch itself is checked out in the project folder.'))
  if (preview.dirtyFiles.length) return block(tn(preview.dirtyFiles.length, 'The project folder has uncommitted changes ({count} file). Commit or stash them first, then merge.', 'The project folder has uncommitted changes ({count} files). Commit or stash them first, then merge.'))
  if (!preview.files.length) return block(t('No changes compared to the project.'))

  // Probe-Commit für uncommittete Worktree-Änderungen: nur ein Objekt, keine Referenz wird verändert
  out.source = snap.dirtyFiles.length ? await gitOutAt(h, wd.root, ['commit-tree', snap.tree, '-p', snap.tip, '-m', 'Leitstand-Probe'], PROBE_ENV) : snap.tip
  const mt = await mergeTree(h, wd.repoTop, projectHead, out.source)
  preview.conflicts = mt.conflicts
  out.tree = mt.tree
  if (mt.conflicts.length) return block(tn(mt.conflicts.length, 'Conflict in {count} file – cannot merge.', 'Conflict in {count} files – cannot merge.'))
  // Ergebnis gleich dem Projektstand (z. B. nach einem Squash schon übernommen): kein leerer Commit
  if (mt.tree === (await gitOutAt(h, wd.repoTop, ['rev-parse', `${projectHead}^{tree}`]))) return block(t('The changes are already in the project.'))
  preview.ok = true
  return out
}

export async function mergePreview(threadId: string): Promise<MergePreview> {
  const p = await prepare(threadId)
  if ('unavailable' in p) {
    const t = getRepo().getThread(threadId)
    const project = t ? getRepo().getProject(t.projectId) : null
    return { ok: false, blocker: p.unavailable, projectPath: project?.path ?? '', targetBranch: null, branch: t?.branch ?? null, files: [], conflicts: [], dirtyFiles: [], worktreeUncommitted: 0, commits: 0 }
  }
  return p.preview
}

/** Uncommittete Änderungen im Worktree als Commit auf dem Thread-Branch festhalten (nur dieser Branch). */
export async function commitWorktreeChanges(wd: ThreadWorkdir): Promise<boolean> {
  const h = wd.host
  const status = parsePorcelainZ(await gitOutAt(h, wd.root, ['status', '--porcelain', '-z', '--untracked-files=all']))
  if (!status.length) return false
  await gitOutAt(h, wd.root, ['add', '-A', '--', '.'])
  // Hilfs-Commit ohne Hooks: im Worktree fehlen oft node_modules (husky/lint-staged), Auto-Fix-Hooks würden den Stand nach der Vorschau ändern
  const r = await h.run(wd.root, ['commit', '-q', '--no-verify', '-m', `${PRODUCT_NAME}: open changes from thread “${wd.thread.title}”`])
  if (!r.ok) throw new Error(t('Could not commit the open changes in the worktree: {error}', { error: r.err.split('\n').slice(0, 3).join(' ') }))
  return true
}

export async function mergeThread(threadId: string, mode: MergeMode, message?: string): Promise<MergeResult> {
  if (mode !== 'merge' && mode !== 'squash') throw new Error(t('Unknown merge mode'))
  const first = await prepare(threadId)
  if ('unavailable' in first) return { ok: false, commit: null, conflicts: [], message: first.unavailable }
  if (!first.preview.ok) return { ok: false, commit: null, conflicts: first.preview.conflicts, message: first.preview.blocker ?? t('Cannot merge') }
  const wd = first.wd
  await commitWorktreeChanges(wd)
  // Nach dem Festhalten neu prüfen (der Projektordner könnte sich inzwischen geändert haben)
  const p = await prepare(threadId)
  if ('unavailable' in p) return { ok: false, commit: null, conflicts: [], message: p.unavailable }
  if (!p.preview.ok || !p.tree || !p.projectHead || !p.source) return { ok: false, commit: null, conflicts: p.preview.conflicts, message: p.preview.blocker ?? t('Cannot merge') }

  const title = wd.thread.title
  const msg = (message?.trim() || (mode === 'squash' ? title : `Merge thread “${title}” (${wd.branch})`)) + `\n\n${PRODUCT_NAME} thread ${wd.thread.id}, branch ${wd.branch}`
  const parents = mode === 'merge' ? ['-p', p.projectHead, '-p', p.source] : ['-p', p.projectHead]
  const commit = await gitOutAt(wd.host, wd.repoTop, ['commit-tree', p.tree, ...parents, '-m', msg])
  // Nur vorspulen: scheitert ohne Änderung, falls der Projektordner sich inzwischen bewegt hat
  const ff = await wd.host.run(wd.repoTop, ['merge', '--ff-only', '-q', commit])
  if (!ff.ok) return { ok: false, commit: null, conflicts: [], message: t('Project folder unchanged – cannot fast-forward: {error}', { error: ff.err.split('\n')[0] }) }
  const head = await gitOutAt(wd.host, wd.repoTop, ['rev-parse', 'HEAD'])
  if (head !== commit) return { ok: false, commit: null, conflicts: [], message: t('Unexpected state after merging – please check the project folder.') }

  const repo = getRepo()
  const target = p.preview.targetBranch
  repo.addEvent('thread.merged', { mode, target, commit, branch: wd.branch, files: p.preview.files.length, ...(wd.host.location ? { location: wd.host.location } : {}) }, wd.project.id, wd.thread.id)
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

/** Worktree entfernen und den leitstand/*-Branch dieses Threads löschen; Thread auf erledigt (verworfen). */
export async function discardThread(threadId: string): Promise<void> {
  const repo = getRepo()
  const thread = repo.getThread(threadId)
  if (!thread) throw new Error(t('Thread not found'))
  if (RUNNING.has(thread.status) || isThreadActive(thread.id)) throw new Error(t('The thread is still working – stop it first, then discard.'))
  const project = repo.getProject(thread.projectId)
  if (!project) throw new Error(t('Project not found'))
  const notes: string[] = []
  // Offenes Terminal im Worktree zuerst beenden, sonst hängt die Shell in einem gelöschten Ordner
  closeThreadPty(thread.id)
  const root = worktreeRootFor(project.id, thread.id)
  const branch = thread.branch
  const local = (project.location ?? 'local') === 'local'
  if (local && existsSync(project.path)) {
    const top = await git(project.path, ['rev-parse', '--show-toplevel'])
    if (top.ok) {
      const repoTop = top.out.trim()
      if (existsSync(root)) {
        // Nur entfernen, wenn git den Ordner wirklich als (Neben-)Worktree dieses Repos kennt – nie den Projektordner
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

  repo.addEvent('thread.discarded', { branch, notes }, project.id, thread.id)
  const th = repo.updateThread(thread.id, { status: 'done', stepText: t('Discarded') })
  emitUi({ type: 'thread.updated', projectId: th.projectId, threadId: th.id })
  postChatEvent(project.id, thread.id, thread.title, notes.length ? t('Thread “{title}” discarded: {notes}.', { title: thread.title, notes: notes.join(', ') }) : t('Thread “{title}” discarded.', { title: thread.title }), { event: 'thread.discarded', branch })
}

/**
 * SSH: Worktree am Ziel entfernen (nur <repo>.leitstand-worktrees/<threadId>, nur wenn git ihn als Neben-Worktree kennt)
 * und den eigenen leitstand/*-Branch löschen. Docker: nichts anfassen.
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
