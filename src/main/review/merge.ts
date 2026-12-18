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
  if (r.code !== 0 && r.code !== 1) throw new Error(`Konfliktprüfung fehlgeschlagen: ${r.err.split('\n')[0]}`)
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

  if (RUNNING.has(wd.thread.status) || isThreadActive(wd.thread.id)) return block('Der Thread arbeitet noch – erst nach dem Lauf übernehmen.')
  if (!preview.targetBranch) return block('Im Projektordner ist kein Branch ausgecheckt (losgelöster HEAD).')
  if (preview.targetBranch === wd.branch) return block('Im Projektordner ist der Thread-Branch selbst ausgecheckt.')
  if (preview.dirtyFiles.length) return block(`Der Projektordner hat uncommittete Änderungen (${preview.dirtyFiles.length} ${preview.dirtyFiles.length === 1 ? 'Datei' : 'Dateien'}). Erst committen oder beiseitelegen, dann übernehmen.`)
  if (!preview.files.length) return block('Keine Änderungen gegenüber dem Projekt.')

  // Probe-Commit für uncommittete Worktree-Änderungen: nur ein Objekt, keine Referenz wird verändert
  out.source = snap.dirtyFiles.length ? await gitOutAt(h, wd.root, ['commit-tree', snap.tree, '-p', snap.tip, '-m', 'Leitstand-Probe'], PROBE_ENV) : snap.tip
  const mt = await mergeTree(h, wd.repoTop, projectHead, out.source)
  preview.conflicts = mt.conflicts
  out.tree = mt.tree
  if (mt.conflicts.length) return block(`Konflikt in ${mt.conflicts.length} ${mt.conflicts.length === 1 ? 'Datei' : 'Dateien'} – Übernehmen nicht möglich.`)
  // Ergebnis gleich dem Projektstand (z. B. nach einem Squash schon übernommen): kein leerer Commit
  if (mt.tree === (await gitOutAt(h, wd.repoTop, ['rev-parse', `${projectHead}^{tree}`]))) return block('Die Änderungen sind im Projekt schon enthalten.')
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
  const r = await h.run(wd.root, ['commit', '-q', '--no-verify', '-m', `${PRODUCT_NAME}: offene Änderungen aus Thread „${wd.thread.title}“`])
  if (!r.ok) throw new Error(`Offene Änderungen im Worktree ließen sich nicht committen: ${r.err.split('\n').slice(0, 3).join(' ')}`)
  return true
}

export async function mergeThread(threadId: string, mode: MergeMode, message?: string): Promise<MergeResult> {
  if (mode !== 'merge' && mode !== 'squash') throw new Error('Unbekannte Art des Übernehmens')
  const first = await prepare(threadId)
  if ('unavailable' in first) return { ok: false, commit: null, conflicts: [], message: first.unavailable }
  if (!first.preview.ok) return { ok: false, commit: null, conflicts: first.preview.conflicts, message: first.preview.blocker ?? 'Übernehmen nicht möglich' }
  const wd = first.wd
  await commitWorktreeChanges(wd)
  // Nach dem Festhalten neu prüfen (der Projektordner könnte sich inzwischen geändert haben)
  const p = await prepare(threadId)
  if ('unavailable' in p) return { ok: false, commit: null, conflicts: [], message: p.unavailable }
  if (!p.preview.ok || !p.tree || !p.projectHead || !p.source) return { ok: false, commit: null, conflicts: p.preview.conflicts, message: p.preview.blocker ?? 'Übernehmen nicht möglich' }

  const title = wd.thread.title
  const msg = (message?.trim() || (mode === 'squash' ? title : `Thread „${title}“ übernehmen (${wd.branch})`)) + `\n\n${PRODUCT_NAME}-Thread ${wd.thread.id}, Branch ${wd.branch}`
  const parents = mode === 'merge' ? ['-p', p.projectHead, '-p', p.source] : ['-p', p.projectHead]
  const commit = await gitOutAt(wd.host, wd.repoTop, ['commit-tree', p.tree, ...parents, '-m', msg])
  // Nur vorspulen: scheitert ohne Änderung, falls der Projektordner sich inzwischen bewegt hat
  const ff = await wd.host.run(wd.repoTop, ['merge', '--ff-only', '-q', commit])
  if (!ff.ok) return { ok: false, commit: null, conflicts: [], message: `Projektordner unverändert – Vorspulen nicht möglich: ${ff.err.split('\n')[0]}` }
  const head = await gitOutAt(wd.host, wd.repoTop, ['rev-parse', 'HEAD'])
  if (head !== commit) return { ok: false, commit: null, conflicts: [], message: 'Unerwarteter Stand nach dem Übernehmen – bitte im Projektordner prüfen.' }

  const repo = getRepo()
  const target = p.preview.targetBranch
  repo.addEvent('thread.merged', { mode, target, commit, branch: wd.branch, files: p.preview.files.length, ...(wd.host.location ? { location: wd.host.location } : {}) }, wd.project.id, wd.thread.id)
  const t = repo.updateThread(wd.thread.id, { status: 'done', stepText: `Übernommen in ${target}` })
  emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  postChatEvent(
    wd.project.id,
    wd.thread.id,
    title,
    `Änderungen aus „${title}“ übernommen: ${p.preview.files.length} ${p.preview.files.length === 1 ? 'Datei' : 'Dateien'} per ${mode === 'squash' ? 'Squash' : 'Merge'} in ${target}${wd.remote ? ` auf ${wd.remote.host}` : ''} (${commit.slice(0, 8)}).`,
    { event: 'thread.merged', commit, target, mode }
  )
  return { ok: true, commit, conflicts: [], message: `Übernommen in ${target}` }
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
  if (!thread) throw new Error('Thread nicht gefunden')
  if (RUNNING.has(thread.status) || isThreadActive(thread.id)) throw new Error('Der Thread arbeitet noch – erst stoppen, dann verwerfen.')
  const project = repo.getProject(thread.projectId)
  if (!project) throw new Error('Projekt nicht gefunden')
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
          if (!rm.ok) throw new Error(`Worktree ließ sich nicht entfernen: ${rm.err.split('\n')[0]}`)
          notes.push('Worktree entfernt')
        } else notes.push('Worktree nicht als Worktree des Repos registriert – nicht angefasst')
      }
      if (branch && branch.startsWith('leitstand/')) {
        const exists = await git(repoTop, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
        if (exists.ok) {
          const del = await git(repoTop, ['branch', '-D', '--', branch])
          if (!del.ok) throw new Error(`Branch ${branch} ließ sich nicht löschen: ${del.err.split('\n')[0]}`)
          notes.push(`Branch ${branch} gelöscht`)
        }
      }
    }
  } else if (!local) notes.push(...(await discardRemote(project.location ?? '', project.path, thread.worktreePath, thread.id, branch)))
  if (local && !existsSync(join(root, '.git')) && !notes.length) notes.push('kein eigener Worktree')

  repo.addEvent('thread.discarded', { branch, notes }, project.id, thread.id)
  const t = repo.updateThread(thread.id, { status: 'done', stepText: 'Verworfen' })
  emitUi({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  postChatEvent(project.id, thread.id, thread.title, `Thread „${thread.title}“ verworfen${notes.length ? ': ' + notes.join(', ') : ''}.`, { event: 'thread.discarded', branch })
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
  if (!target || target.kind !== 'ssh') return ['Arbeitsort nicht lokal – Worktree und Branch bleiben am Ziel']
  const notes: string[] = []
  const host: GitHost = remoteGitHost(target)
  const p = await probeRemoteWorkdir(target, projectPath, worktreePath, threadId, branch ?? '')
  if (p.state === 'unreachable') throw new Error(`${target.host} ist nicht erreichbar – nichts verworfen (${p.detail ?? 'unbekannt'}).`)
  if (!p.repoTop) return [`Projektordner auf ${target.host} ist kein Git-Repo – nichts angefasst`]
  if ((p.state === 'ok' || p.state === 'wrongbranch') && p.root && p.root !== p.repoTop) {
    const list = await gitOutAt(host, p.repoTop, ['worktree', 'list', '--porcelain'])
    const paths = list.split('\n').filter((l) => l.startsWith('worktree ')).map((l) => l.slice(9))
    if (paths[0] !== p.root && paths.includes(p.root)) {
      const rm = await host.run(p.repoTop, ['worktree', 'remove', '--force', p.root])
      if (!rm.ok) throw new Error(`Worktree auf ${target.host} ließ sich nicht entfernen: ${rm.err.split('\n')[0]}`)
      notes.push(`Worktree auf ${target.host} entfernt`)
    } else notes.push(`Worktree auf ${target.host} nicht als Worktree des Repos registriert – nicht angefasst`)
  } else if (p.state === 'foreign') notes.push(`Worktree auf ${target.host} gehört nicht zu diesem Thread – nicht angefasst`)
  if (branch && branch.startsWith('leitstand/')) {
    const exists = await host.run(p.repoTop, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`])
    if (exists.ok) {
      const del = await host.run(p.repoTop, ['branch', '-D', '--', branch])
      if (!del.ok) throw new Error(`Branch ${branch} auf ${target.host} ließ sich nicht löschen: ${del.err.split('\n')[0]}`)
      notes.push(`Branch ${branch} auf ${target.host} gelöscht`)
    }
  }
  if (!notes.length) notes.push(`kein eigener Worktree auf ${target.host}`)
  return notes
}
