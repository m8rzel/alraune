// What a thread pushed itself (or what was merged on GitHub) has to end up in the project folder too, without a further
// step. This decides whether it got there: then the thread counts as merged; otherwise it stays open and the user hears why.
import type { Project, Thread } from '@shared/types'
import { parsePullRequestKey, type PullRequestInfo } from '@shared/pull-requests'
import { folderReason } from '@shared/folder-state'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { pushCoordinatorNote } from '../coordinator/chat'
import { NO_HOOKS, onFolderMoved, projectsIn, syncProject } from '../projects/folder-sync'
import { nameFromUrl, projectBinding } from '../github/service'
import { isThreadActive } from '../threads/manager'
import { plainTitle } from '@shared/notice-text'
import { isAncestor, lastMerge, resolveThreadWorkdir, type ThreadWorkdir } from './diff'
import { git, gitOut } from './git'
import { postChatEvent, unappliedFiles } from './merge'
import { t } from '@shared/i18n'

/** The thread made commits of its own (not just pulled someone else's). */
async function hasOwnCommits(wd: ThreadWorkdir): Promise<boolean> {
  const log = await git(wd.root, ['reflog', 'show', '--format=%H %gs', `refs/heads/${wd.branch}`, '--'])
  const applied = lastMerge(wd.thread.id, wd.project.id)?.payload
  for (const line of log.ok ? log.out.split('\n') : []) {
    // Newest first: everything from here on is in the folder already
    const id = line.slice(0, line.indexOf(' '))
    if (id && (id === applied?.tip || id === applied?.commit)) return false
    if (/^\S+ (commit|cherry-pick|revert|am)\b/.test(line)) return true
  }
  return false
}

async function localWorkdir(threadId: string): Promise<ThreadWorkdir | null> {
  const wd = await resolveThreadWorkdir(threadId).catch(() => null)
  return wd && !wd.remote ? wd : null
}

const branchOf = async (wd: ThreadWorkdir): Promise<string> => (await git(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD'])).out.trim() || 'HEAD'

/** The thread's changes are in the project folder although nobody clicked "Merge" (pushed, or merged on GitHub). */
function recordArrived(project: Project, thread: Thread, target: string, tip: string, branch: string): void {
  getRepo().addEvent('thread.merged', { mode: 'push', target, commit: tip, tip, branch }, project.id, thread.id)
  postChatEvent(project.id, thread.id, thread.title, t('The changes from “{title}” are now in the project folder ({target}).', { title: thread.title, target }), { event: 'thread.merged', commit: tip, target, mode: 'push' })
}

/** Told once per commit, also if the thread pushes again or ends. */
const told = new Map<string, string>()

/**
 * After a push from the thread's worktree: update the project folder right away. 'arrived' = the pushed commits are in the
 * folder, 'blocked' = pushed to its branch but the folder could not follow (the user was told), null = nothing of that kind,
 * e.g. only the thread's own branch was pushed for a pull request.
 */
export async function followPush(threadId: string, opts: { pushed: boolean }): Promise<'arrived' | 'blocked' | null> {
  const thread = getRepo().getThread(threadId)
  const project = thread && getRepo().getProject(thread.projectId)
  // Most common case first: a folder without a remote branch has nothing to follow
  if (!project || (project.location ?? 'local') !== 'local' || !(await git(project.path, ['rev-parse', '--verify', '--quiet', '@{upstream}'])).ok) return null
  const wd = await localWorkdir(threadId)
  if (!wd) return null
  const state = await syncProject(wd.project.id, { minGapMs: opts.pushed ? 0 : Infinity })
  const tip = await gitOut(wd.root, ['rev-parse', 'HEAD'])
  if (!(await isAncestor(wd.repoTop, tip, '@{upstream}')) || !(await hasOwnCommits(wd))) return null
  if (await isAncestor(wd.repoTop, tip, 'HEAD')) return 'arrived'
  if (!state) return null
  if (told.get(threadId) !== tip) {
    told.set(threadId, tip)
    const { project, thread } = wd
    const reason = folderReason(state)
    const message = getRepo().addMessage({ projectId: project.id, threadId, role: 'system', kind: 'status', content: t('Pushed, but the project folder does not have it yet. {reason}', { reason }) })
    emitUi({ type: 'message.created', projectId: project.id, threadId, message })
    postChatEvent(project.id, threadId, thread.title, t('The changes from “{title}” are pushed, but the project folder does not have them yet. {reason}', { title: thread.title, reason }), { event: 'folder.behind' })
    pushCoordinatorNote(project.id, `Thread "${plainTitle(thread.title)}" (${threadId}) pushed to ${state.branch}, but the project folder could not follow and does not have these changes yet. The chat already tells the user. Do not say that everything is applied. Reason: ${reason}`, { wake: false })
  }
  return 'blocked'
}

/** End of a run: like followPush, and remembers that the changes arrived. null also if that was already known. */
export async function settlePushed(threadId: string, opts: { pushed: boolean }): Promise<{ state: 'arrived' | 'blocked'; target: string } | null> {
  const state = await followPush(threadId, opts)
  const wd = state && (await localWorkdir(threadId))
  if (!state || !wd) return null
  const target = await branchOf(wd)
  if (state === 'blocked') return { state, target }
  // More work on top that was not pushed: that is still open
  if ((await gitOut(wd.root, ['status', '--porcelain'])).trim()) return null
  const tip = await gitOut(wd.root, ['rev-parse', 'HEAD'])
  const last = lastMerge(threadId, wd.project.id)
  if (last?.payload.tip === tip || last?.payload.commit === tip) return null
  recordArrived(wd.project, wd.thread, target, tip, wd.branch)
  return { state, target }
}

/**
 * The project folder is at another commit: threads waiting for review whose changes came along are done. On the first look
 * since the app started only those that were waiting for exactly this, so old threads do not all report at once.
 */
async function settleArrived(repoTop: string, known: boolean): Promise<void> {
  const repo = getRepo()
  for (const project of projectsIn(repoTop)) {
    for (const thread of repo.listThreads(project.id)) {
      if (thread.status !== 'review' || !thread.branch || isThreadActive(thread.id)) continue
      if (!known && thread.stepText !== t('Pushed – not in the project folder yet')) continue
      const wd = await localWorkdir(thread.id)
      if (!wd || !(await hasOwnCommits(wd)) || (await unappliedFiles(thread.id)) !== 0) continue
      const target = await branchOf(wd)
      const tip = await gitOut(wd.root, ['rev-parse', 'HEAD'])
      if (repo.getThread(thread.id)?.status !== 'review' || isThreadActive(thread.id)) continue
      recordArrived(project, thread, target, tip, wd.branch)
      repo.updateThread(thread.id, { status: 'done', stepText: t('Merged into {target}', { target }) })
      emitUi({ type: 'thread.updated', projectId: project.id, threadId: thread.id })
    }
  }
}
onFolderMoved(settleArrived)

/**
 * Before a thread continues: take the commit that was applied to the project folder into the thread's own branch. Otherwise a
 * later push from there would put a second version of the same work next to the applied (squashed) one, and the folder and
 * the remote would drift apart. Only touches the thread's worktree, and only if nothing was done there since.
 * null = nothing to take over, known without waiting.
 */
export function takeOverApplied(threadId: string): Promise<void> | null {
  const thread = getRepo().getThread(threadId)
  const { commit, tip } = (thread && lastMerge(threadId, thread.projectId)?.payload) ?? {}
  if (!thread || (getRepo().getProject(thread.projectId)?.location ?? 'local') !== 'local') return null
  if (typeof commit !== 'string' || typeof tip !== 'string' || commit === tip) return null
  return takeOver(threadId, commit, tip).catch((err) => console.warn('[review] Applied state not taken over into the thread:', (err as Error).message))
}

async function takeOver(threadId: string, commit: string, tip: string): Promise<void> {
  const wd = await localWorkdir(threadId)
  if (!wd || (await gitOut(wd.root, ['rev-parse', 'HEAD'])) !== tip || (await gitOut(wd.root, ['status', '--porcelain'])).trim()) return
  // Applied as a squash: both histories meet in one commit with exactly the applied content
  const to = (await isAncestor(wd.root, tip, commit)) ? commit : await gitOut(wd.root, ['commit-tree', `${commit}^{tree}`, '-p', commit, '-p', tip, '-m', `Merge ${await branchOf(wd)}`])
  const r = await git(wd.root, [...NO_HOOKS, 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '-q', to])
  if (!r.ok) console.warn('[review] Applied state not taken over into the thread:', r.err.split('\n')[0])
}

/** A pull request turned out to be merged: the projects of this GitHub repo (owner/name) fetch right away. */
async function pullRequestMerged(nameWithOwner: string): Promise<void> {
  for (const p of getRepo().listProjects()) {
    if ((p.location ?? 'local') !== 'local') continue
    const url = (await projectBinding(p.id).catch(() => null))?.remote?.url
    if (url && nameFromUrl(url)?.toLowerCase() === nameWithOwner.toLowerCase()) await syncProject(p.id, { minGapMs: 0 })
  }
}

const lastState = new Map<string, PullRequestInfo['state']>()
/** The pull request links on screen ask regularly. One that has just been merged: the project folder gets it right away. */
export async function notePullRequestStates(states: Record<string, Pick<PullRequestInfo, 'state'>>): Promise<void> {
  const merged = new Set<string>()
  for (const [key, { state }] of Object.entries(states)) {
    const before = lastState.get(key)
    lastState.set(key, state)
    const ref = parsePullRequestKey(key)
    if (ref && before && before !== 'merged' && state === 'merged') merged.add(`${ref.owner}/${ref.repo}`)
  }
  for (const repo of merged) await pullRequestMerged(repo)
}
