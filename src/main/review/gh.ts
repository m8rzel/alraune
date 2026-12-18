// Pull Request über die gh-CLI. Leitstand meldet nie selbst bei gh an: ist gh nicht angemeldet, gibt es nur einen
// Hinweis mit dem Befehl. Gepusht wird ausschließlich der leitstand/*-Branch des Threads, nie force.
// gh-Binärdatei per LEITSTAND_GH_BIN überschreibbar (Tests mit Attrappe).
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

export const GH_LOGIN_COMMAND = 'gh auth login'

export function ghBinary(): string | null {
  const o = process.env.LEITSTAND_GH_BIN
  if (o) return o
  return findBinary('gh')
}

/** GitHub-Adresse erkennen (https, ssh, git@). */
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

/** GitHub-Remote des Repos (origin bevorzugt). */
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
  // Entfernte Orte: der Branch liegt am Ziel, gh und Push liefen dort – bewusst nicht angeboten
  const project = thread ? getRepo().getProject(thread.projectId) : null
  if (project && (project.location ?? 'local') !== 'local')
    return {
      ...base,
      unsupported: true,
      reason: `Pull Requests gibt es für Projekte am Arbeitsort „${project.location}“ noch nicht – den Branch ${thread?.branch ?? ''} dort selbst pushen oder die Änderungen übernehmen.`
    }
  let wd
  try {
    wd = await resolveThreadWorkdir(threadId)
  } catch (err) {
    if (err instanceof ReviewUnavailable) return { ...base, reason: err.message }
    throw err
  }
  // Artefakt-Links funktionieren nur in der App → nur der Titel
  const summary = stripArtifactLinks(lastThreadText(threadId, wd.project.id))
  base.body = `${summary.slice(0, 4000)}${summary ? '\n\n' : ''}---\nErstellt mit ${PRODUCT_NAME} (Thread ${wd.thread.id}, Branch ${wd.branch}).`
  const bin = ghBinary()
  base.ghInstalled = !!bin
  const remote = await githubRemote(wd.repoTop)
  base.remote = remote?.name ?? null
  // Zugangsdaten in der URL (https://user:token@…) nie anzeigen
  base.remoteUrl = remote ? remote.url.replace(/^(https?:\/\/)[^@/]+@/i, '$1') : null
  const cur = await git(wd.repoTop, ['symbolic-ref', '--short', '-q', 'HEAD'])
  base.defaultBase = cur.ok && !cur.out.trim().startsWith('leitstand/') ? cur.out.trim() : null
  base.bases = (await git(wd.repoTop, ['for-each-ref', '--format=%(refname:short)', 'refs/heads'])).out
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('leitstand/'))
  if (!base.defaultBase) base.defaultBase = base.bases.find((b) => b === 'main' || b === 'master') ?? base.bases[0] ?? null
  if (!bin) return { ...base, reason: 'Die GitHub-CLI gh ist nicht installiert.' }
  if (!remote) return { ...base, reason: 'Das Projekt hat kein GitHub-Remote.' }
  base.loggedIn = await ghLoggedIn(bin, wd.repoTop)
  if (!base.loggedIn) return { ...base, reason: 'gh ist nicht angemeldet. Melde dich selbst im Terminal an.', loginCommand: GH_LOGIN_COMMAND }
  return { ...base, available: true }
}

const SAFE_REF = /^[A-Za-z0-9._/-]+$/

export async function createPr(threadId: string, input: PrInput): Promise<PrResult> {
  const st0 = getRepo().getThread(threadId)?.status
  if (isThreadActive(threadId) || st0 === 'running' || st0 === 'queued') throw new Error('Der Thread arbeitet noch – erst nach dem Lauf einen Pull Request erstellen.')
  const st = await prStatus(threadId)
  if (!st.available || !st.remote) throw new Error(st.reason ?? 'Pull Request nicht möglich')
  const title = String(input?.title ?? '').trim()
  const body = String(input?.body ?? '')
  const baseBranch = String(input?.base ?? '').trim()
  if (!title) throw new Error('Titel fehlt')
  if (!baseBranch || baseBranch.startsWith('-') || !SAFE_REF.test(baseBranch)) throw new Error('Ungültiger Ziel-Branch')
  const wd = await resolveThreadWorkdir(threadId)
  // SSH: der Pfad gilt am Ziel – lokale git-Befehle träfen den gleichnamigen Ordner hier
  if (wd.remote) throw new Error('Pull Requests für SSH-Projekte gibt es noch nicht.')
  if (!wd.branch.startsWith('leitstand/') || !SAFE_REF.test(wd.branch)) throw new Error('Thread-Branch ist kein leitstand/*-Branch')
  if (baseBranch === wd.branch) throw new Error('Ziel-Branch ist der Thread-Branch selbst')
  await commitWorktreeChanges(wd)
  // Nur den Thread-Branch pushen, ohne force
  // pre-push-Hooks des Repos laufen bewusst (wie beim eigenen Push); Netz und Hooks dürfen länger dauern
  const push = await git(wd.repoTop, ['push', st.remote, `refs/heads/${wd.branch}:refs/heads/${wd.branch}`], undefined, 300_000)
  if (!push.ok) throw new Error(`Push von ${wd.branch} fehlgeschlagen: ${push.err.split('\n').slice(-2).join(' ')}`)
  const bin = ghBinary()!
  const r = await runCmd(bin, ['pr', 'create', '--head', wd.branch, '--base', baseBranch, '--title', title, '--body', body], {
    cwd: wd.repoTop,
    timeoutMs: 60000,
    env: { GH_PROMPT_DISABLED: '1', NO_COLOR: '1' }
  })
  if (!r.ok) throw new Error(`gh pr create fehlgeschlagen: ${r.err.split('\n').slice(0, 3).join(' ')}`)
  const url = r.out.split('\n').map((s) => s.trim()).filter((s) => /^https?:\/\//.test(s)).pop() ?? null
  const repo = getRepo()
  repo.addEvent('thread.pr', { url, base: baseBranch, branch: wd.branch }, wd.project.id, wd.thread.id)
  emitUi({ type: 'thread.updated', projectId: wd.project.id, threadId: wd.thread.id })
  postChatEvent(wd.project.id, wd.thread.id, wd.thread.title, `Pull Request für „${wd.thread.title}“ erstellt (${wd.branch} → ${baseBranch})${url ? `: ${url}` : ''}.`, { event: 'thread.pr', url })
  return { url, message: url ? `Pull Request erstellt: ${url}` : 'Pull Request erstellt' }
}

