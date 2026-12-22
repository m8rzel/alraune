// Pull request via the gh CLI. Leitstand never signs in to gh itself: if gh is not signed in, there is only a
// hint with the command. Only the thread's leitstand/* branch is pushed, never with force.
// gh binary can be overridden via LEITSTAND_GH_BIN (tests with a dummy).
import type { GhStatus, PrInput, PrResult } from '@shared/api/review'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { findBinary } from '../harness/util'
import { resolveThreadWorkdir, ReviewUnavailable } from './diff'
import { git, runCmd } from './git'
import { commitWorktreeChanges, postChatEvent } from './merge'
import { isThreadActive } from '../threads/manager'
import { stripArtifactLinks } from '@shared/artifact-links'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

export const GH_LOGIN_COMMAND = 'gh auth login'

export function ghBinary(): string | null {
  const o = process.env.LEITSTAND_GH_BIN
  if (o) return o
  return findBinary('gh')
}

/** Recognize a GitHub address (https, ssh, git@). */
export function isGithubUrl(url: string): boolean {
  return /^(?:https?:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com[:/]|git@github\.com:)[\w.-]+\/[\w.-]+?(?:\.git)?\/?$/i.test(url.trim())
}

let authCache: { bin: string; ok: boolean; at: number } | null = null
const AUTH_TTL_MS = 60_000

export function resetGhCacheForTests(): void {
  authCache = null
}

async function ghLoggedIn(bin: string, cwd: string): Promise<boolean> {
  if (authCache && authCache.bin === bin && Date.now() - authCache.at < AUTH_TTL_MS) return authCache.ok
  const r = await runCmd(bin, ['auth', 'status'], { cwd, timeoutMs: 15000, env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' } })
  authCache = { bin, ok: r.ok, at: Date.now() }
  return r.ok
}

/** GitHub remote of the repo (origin preferred). */
export async function githubRemote(repoTop: string): Promise<{ name: string; url: string } | null> {
  const names = (await git(repoTop, ['remote'])).out.split('\n').map((s) => s.trim()).filter(Boolean)
  names.sort((a, b) => (a === 'origin' ? -1 : b === 'origin' ? 1 : 0))
  for (const name of names) {
    const u = await git(repoTop, ['remote', 'get-url', name])
    if (u.ok && isGithubUrl(u.out)) return { name, url: u.out.trim() }
  }
  return null
}

function lastThreadText(threadId: string, projectId: string): string {
  const msgs = getRepo().listMessages(projectId, threadId, 5000)
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]
    if (m.role === 'thread' && m.kind === 'text' && m.content.trim() && !m.meta.question) return m.content.trim()
  }
  return ''
}

export async function prStatus(threadId: string): Promise<GhStatus> {
  const thread = getRepo().getThread(threadId)
  const base: GhStatus = {
    available: false,
    ghInstalled: false,
    loggedIn: false,
    remote: null,
    remoteUrl: null,
    reason: null,
    loginCommand: null,
    defaultBase: null,
    bases: [],
    title: thread?.title ?? '',
    body: ''
  }
  // Remote locations: the branch lives at the target, gh and push would run there – deliberately not offered
  const project = thread ? getRepo().getProject(thread.projectId) : null
  if (project && (project.location ?? 'local') !== 'local')
    return {
      ...base,
      unsupported: true,
      reason: t('Pull requests are not available yet for projects at the location “{location}” – push branch {branch} there yourself or merge the changes.', { location: project.location, branch: thread?.branch ?? '' })
    }
  let wd
  try {
    wd = await resolveThreadWorkdir(threadId)
  } catch (err) {
    if (err instanceof ReviewUnavailable) return { ...base, reason: err.message }
    throw err
  }
  // Artifact links only work in the app → only the title
  const summary = stripArtifactLinks(lastThreadText(threadId, wd.project.id))
  base.body = `${summary.slice(0, 4000)}${summary ? '\n\n' : ''}---\nCreated with ${PRODUCT_NAME} (thread ${wd.thread.id}, branch ${wd.branch}).`
  const bin = ghBinary()
  base.ghInstalled = !!bin
  const remote = await githubRemote(wd.repoTop)
  base.remote = remote?.name ?? null
  // Never show credentials in the URL (https://user:token@…)
  base.remoteUrl = remote ? remote.url.replace(/^(https?:\/\/)[^@/]+@/i, '$1') : null
  const cur = await git(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD'])
  base.defaultBase = cur.ok && !cur.out.trim().startsWith('leitstand/') ? cur.out.trim() : null
  base.bases = (await git(wd.repoTop, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).out
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('leitstand/'))
  if (!base.defaultBase) base.defaultBase = base.bases.find((b) => b === 'main' || b === 'master') ?? base.bases[0] ?? null
  if (!bin) return { ...base, reason: t('The GitHub CLI gh is not installed.') }
  if (!remote) return { ...base, reason: t('The project has no GitHub remote.') }
  base.loggedIn = await ghLoggedIn(bin, wd.repoTop)
  if (!base.loggedIn) return { ...base, reason: t('gh is not signed in. Sign in yourself in the terminal.'), loginCommand: GH_LOGIN_COMMAND }
  return { ...base, available: true }
}

const SAFE_REF = /^[A-Za-z0-9._/-]+$/

export async function createPr(threadId: string, input: PrInput): Promise<PrResult> {
  const st0 = getRepo().getThread(threadId)?.status
  if (isThreadActive(threadId) || st0 === 'running' || st0 === 'queued') throw new Error(t('The thread is still working – create a pull request after the run.'))
  const st = await prStatus(threadId)
  if (!st.available || !st.remote) throw new Error(st.reason ?? t('Pull request not possible'))
  const title = String(input?.title ?? '').trim()
  const body = String(input?.body ?? '')
  const baseBranch = String(input?.base ?? '').trim()
  if (!title) throw new Error(t('Title missing'))
  if (!baseBranch || baseBranch.startsWith('-') || !SAFE_REF.test(baseBranch)) throw new Error(t('Invalid target branch'))
  const wd = await resolveThreadWorkdir(threadId)
  // SSH: the path applies at the target – local git commands would hit the folder of the same name here
  if (wd.remote) throw new Error(t('Pull requests for SSH projects are not available yet.'))
  if (!wd.branch.startsWith('leitstand/') || !SAFE_REF.test(wd.branch)) throw new Error(t('The thread branch is not a leitstand/* branch'))
  if (baseBranch === wd.branch) throw new Error(t('The target branch is the thread branch itself'))
  await commitWorktreeChanges(wd)
  // Only push the thread branch, without force
  // The repo's pre-push hooks run deliberately (as with your own push); network and hooks may take longer
  const push = await git(wd.repoTop, ['push', st.remote, `refs/heads/${wd.branch}:refs/heads/${wd.branch}`], undefined, 300_000)
  if (!push.ok) throw new Error(t('Push of {branch} failed: {error}', { branch: wd.branch, error: push.err.split('\n').slice(-2).join(' ') }))
  const bin = ghBinary()!
  const r = await runCmd(bin, ['pr', 'create', '--head', wd.branch, '--base', baseBranch, '--title', title, '--body', body], {
    cwd: wd.repoTop,
    timeoutMs: 60000,
    env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }
  })
  if (!r.ok) throw new Error(t('gh pr create failed: {error}', { error: r.err.split('\n').slice(0, 3).join(' ') }))
  const url = r.out.split('\n').map((s) => s.trim()).filter((s) => /^https?:\/\//.test(s)).pop() ?? null
  const repo = getRepo()
  repo.addEvent('thread.pr', { url, base: baseBranch, branch: wd.branch }, wd.project.id, wd.thread.id)
  emitUi({ type: 'thread.updated', projectId: wd.project.id, threadId: wd.thread.id })
  postChatEvent(wd.project.id, wd.thread.id, wd.thread.title, url ? t('Pull request for “{title}” created ({branch} → {base}): {url}.', { title: wd.thread.title, branch: wd.branch, base: baseBranch, url }) : t('Pull request for “{title}” created ({branch} → {base}).', { title: wd.thread.title, branch: wd.branch, base: baseBranch }), { event: 'thread.pr', url })
  return { url, message: url ? t('Pull request created: {url}', { url }) : t('Pull request created') }
}

