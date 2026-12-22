// Several accounts per harness. Each additional account is a folder that the CLI gets as its home (CLAUDE_CONFIG_DIR,
// CODEX_HOME). The CLI keeps the login there or in the keychain under an entry that depends on the folder path – that is
// why an account folder must never be moved. Settings, skills and sessions are links to the main folder, so a thread can
// continue under another account.
// Alraune never signs in itself and never reads or stores a login. It only knows the name and the folder.
import { existsSync, linkSync, lstatSync, mkdirSync, readdirSync, readlinkSync, rmSync, statSync, symlinkSync, unlinkSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { ACCOUNT_HARNESSES, MAIN_ACCOUNT, supportsAccounts, type ThreadAccount } from '@shared/api/harness-accounts'
import type { HarnessId } from '@shared/types'
import { t as tr } from '@shared/i18n'
import { getCtx, getRepo } from '../context'
import { newId } from '../db/db'

/** Account of a run; undefined everywhere means: main account, the CLI is started as before. */
export interface RunAccount {
  id: string
  dir: string
}

export interface StoredAccount {
  id: string
  harness: HarnessId
  label: string
  dir: string
}

const ACCOUNTS_KEY = 'harness.accounts'
const MAIN_LABELS_KEY = 'harness.mainAccountLabels'
const DEFAULTS_KEY = 'harness.defaultAccount'
const SESSION_ACCOUNTS_KEY = 'harness.codexSessionAccounts'
const projectKey = (projectId: string) => `harness.projectAccounts.${projectId}`
const threadKey = (threadId: string) => `threads.account.${threadId}`

const LABEL_MAX = 40

// ---------------------------------------------------------------------------------------------
// Stored accounts

/** Settings are not available before initContext (e.g. in parser tests): then there is only the main account. */
function setting<T>(key: string, fallback: T): T {
  try {
    return getRepo().getSetting<T>(key, fallback)
  } catch {
    return fallback
  }
}

export function extraAccounts(harness?: HarnessId): StoredAccount[] {
  const list = setting<StoredAccount[]>(ACCOUNTS_KEY, [])
  return harness ? list.filter((a) => a.harness === harness) : list
}

export function hasAccount(harness: HarnessId, id: string): boolean {
  return id === MAIN_ACCOUNT || extraAccounts(harness).some((a) => a.id === id)
}

export function accountLabel(harness: HarnessId, id: string): string {
  if (id === MAIN_ACCOUNT) return setting<Partial<Record<HarnessId, string>>>(MAIN_LABELS_KEY, {})[harness] || tr('Main account')
  return extraAccounts(harness).find((a) => a.id === id)?.label ?? tr('Removed account')
}

/** All accounts of a harness, main account first. */
export function listAccounts(harness: HarnessId): { id: string; label: string; dir: string | null }[] {
  return [{ id: MAIN_ACCOUNT, label: accountLabel(harness, MAIN_ACCOUNT), dir: null }, ...extraAccounts(harness).map(({ id, label, dir }) => ({ id, label, dir }))]
}

function checkHarness(harness: HarnessId): void {
  if (!supportsAccounts(harness)) throw new Error(tr('Several accounts are not available for this harness yet'))
}
function checkAccount(harness: HarnessId, id: string): void {
  checkHarness(harness)
  if (!hasAccount(harness, id)) throw new Error(tr('This account no longer exists'))
}

function checkLabel(harness: HarnessId, label: string, exceptId?: string): string {
  const l = label.replace(/\s+/g, ' ').trim().slice(0, LABEL_MAX)
  if (!l) throw new Error(tr('Please enter a name for the account'))
  if (listAccounts(harness).some((a) => a.id !== exceptId && a.label.toLowerCase() === l.toLowerCase())) throw new Error(tr('There is already an account with this name'))
  return l
}

/**
 * Folder for all account folders. Fixed and independent of the app's data folder: the keychain entry of Claude Code and
 * Codex depends on the path. Tests and test instances stay inside their own data folder.
 */
export function accountsRoot(): string {
  if (process.env.LEITSTAND_TEST === '1' || process.env.VITEST) return join(getCtx().dataDir, 'accounts')
  return join(homedir(), '.alraune', 'accounts')
}

export function addAccount(harness: HarnessId, label: string): StoredAccount {
  checkHarness(harness)
  const l = checkLabel(harness, label)
  const id = newId('acc')
  const account: StoredAccount = { id, harness, label: l, dir: join(accountsRoot(), harness, id) }
  prepareAccountDir(harness, account.dir)
  getRepo().setSetting(ACCOUNTS_KEY, [...extraAccounts(), account])
  return account
}

export function renameAccount(harness: HarnessId, id: string, label: string): void {
  checkAccount(harness, id)
  const l = checkLabel(harness, label, id)
  if (id === MAIN_ACCOUNT) getRepo().setSetting(MAIN_LABELS_KEY, { ...setting(MAIN_LABELS_KEY, {}), [harness]: l })
  else getRepo().setSetting(ACCOUNTS_KEY, extraAccounts().map((a) => (a.id === id ? { ...a, label: l } : a)))
}

/** Removes the entry and its folder. Pins that point to it fall back to the default on their own. Returns the folder if it was kept. */
export function removeAccount(harness: HarnessId, id: string): string | null {
  if (id === MAIN_ACCOUNT) throw new Error(tr('The main account cannot be removed'))
  checkAccount(harness, id)
  const account = extraAccounts(harness).find((a) => a.id === id)!
  const kept = removeAccountDir(harness, account.dir) ? null : account.dir
  getRepo().setSetting(ACCOUNTS_KEY, extraAccounts().filter((a) => a.id !== id))
  if (defaultAccount(harness) === MAIN_ACCOUNT) setDefaultAccount(harness, MAIN_ACCOUNT)
  return kept
}

// ---------------------------------------------------------------------------------------------
// Which account applies

export function defaultAccount(harness: HarnessId): string {
  const id = setting<Partial<Record<HarnessId, string>>>(DEFAULTS_KEY, {})[harness]
  return id && hasAccount(harness, id) ? id : MAIN_ACCOUNT
}
export function setDefaultAccount(harness: HarnessId, id: string): void {
  checkAccount(harness, id)
  getRepo().setSetting(DEFAULTS_KEY, { ...setting(DEFAULTS_KEY, {}), [harness]: id })
}

export function projectAccounts(projectId: string): Partial<Record<HarnessId, string>> {
  const stored = setting<Partial<Record<HarnessId, string>>>(projectKey(projectId), {})
  return Object.fromEntries(Object.entries(stored).filter(([h, id]) => id && hasAccount(h as HarnessId, id)))
}
export function setProjectAccount(projectId: string, harness: HarnessId, id: string | null): void {
  if (id) checkAccount(harness, id)
  const next = { ...projectAccounts(projectId) }
  if (id) next[harness] = id
  else delete next[harness]
  getRepo().setSetting(projectKey(projectId), next)
}

export function setThreadAccount(threadId: string, harness: HarnessId, id: string): void {
  checkAccount(harness, id)
  getRepo().setSetting(threadKey(threadId), { ...setting(threadKey(threadId), {}), [harness]: id })
}

const isLocal = (projectId: string | null | undefined): boolean => {
  if (!projectId) return true
  try {
    const loc = getRepo().getProject(projectId)?.location || 'local'
    return loc === 'local'
  } catch {
    return true
  }
}

function hasThreadSession(threadId: string, harness: HarnessId): boolean {
  try {
    return !!getRepo().db.prepare('SELECT 1 FROM thread_sessions WHERE thread_id = ? AND harness = ?').get(threadId, harness)
  } catch {
    return false
  }
}

/**
 * Order: fixed in the project, then the thread's own account, then the default. A thread that already ran before accounts
 * existed stays on the main account, so a new default does not move old chats to another login.
 * Remote work locations (SSH, Docker) use the login of the target, i.e. always the main account here.
 */
export function resolveAccount(harness: HarnessId, ctx: { projectId?: string | null; threadId?: string | null; /** coordinator: runs on this computer even if the project's threads do not */ local?: boolean } = {}): ThreadAccount {
  if (!supportsAccounts(harness) || (!ctx.local && !isLocal(ctx.projectId))) return { accountId: MAIN_ACCOUNT, source: 'default' }
  const fixed = ctx.projectId ? projectAccounts(ctx.projectId)[harness] : undefined
  if (fixed) return { accountId: fixed, source: 'project' }
  if (ctx.threadId) {
    const own = setting<Partial<Record<HarnessId, string>>>(threadKey(ctx.threadId), {})[harness]
    if (own && hasAccount(harness, own)) return { accountId: own, source: 'thread' }
    if (!own && hasThreadSession(ctx.threadId, harness)) return { accountId: MAIN_ACCOUNT, source: 'thread' }
  }
  return { accountId: defaultAccount(harness), source: 'default' }
}

/** Account for a run, with its folder checked. undefined = main account. */
export function runAccount(harness: HarnessId, accountId: string): RunAccount | undefined {
  if (accountId === MAIN_ACCOUNT) return undefined
  const a = extraAccounts(harness).find((x) => x.id === accountId)
  if (!a) return undefined
  prepareAccountDir(harness, a.dir)
  return { id: a.id, dir: a.dir }
}

/**
 * Environment for the CLI. Login variables from the user's shell would take precedence over the login in the folder and
 * bill the wrong account, so they are removed for additional accounts.
 */
export function accountEnv(harness: HarnessId, account: { dir: string } | null | undefined): Record<string, string | undefined> {
  if (!account) return {}
  if (harness === 'claude-code') return { CLAUDE_CONFIG_DIR: account.dir, ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined }
  if (harness === 'codex') return { CODEX_HOME: account.dir, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined }
  return {}
}

/**
 * Where Codex keeps the login of an additional account. macOS: keychain, never a plain file. Elsewhere "auto", because
 * many Linux systems have no secret service. Must be the same for login, status and runs.
 */
export const codexCredentialArgs = (platform: NodeJS.Platform = process.platform): string[] => ['-c', `cli_auth_credentials_store="${platform === 'darwin' ? 'keyring' : 'auto'}"`]

const shQuote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`

/** Command that signs an additional account in; the user runs it in the terminal (Windows: PowerShell). */
export function accountLoginCommand(harness: HarnessId, dir: string, platform: NodeJS.Platform = process.platform): string {
  const name = harness === 'codex' ? 'CODEX_HOME' : 'CLAUDE_CONFIG_DIR'
  const quote = platform === 'win32' ? psQuote : shQuote
  const cmd = harness === 'codex' ? `codex ${codexCredentialArgs(platform).map((a) => (a === '-c' ? a : quote(a))).join(' ')} login` : 'claude auth login'
  return platform === 'win32' ? `$env:${name}=${quote(dir)}; ${cmd}` : `${name}=${quote(dir)} ${cmd}`
}

// ---------------------------------------------------------------------------------------------
// Folder with links to the main account

/** The folder the CLI uses without Alraune. */
export function mainDir(harness: HarnessId): string {
  if (harness === 'codex') return process.env.CODEX_HOME || join(homedir(), '.codex')
  return process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
}

/** Shared entries. create: must exist in the main folder, otherwise the CLI would start its own copy in the account folder. */
const SHARED: Partial<Record<HarnessId, { name: string; create?: boolean }[]>> = {
  'claude-code': [
    { name: 'projects', create: true },
    { name: 'plugins', create: true },
    { name: 'settings.json' },
    { name: 'CLAUDE.md' },
    { name: 'keybindings.json' },
    { name: 'skills' },
    { name: 'commands' },
    { name: 'agents' },
    { name: 'hooks' },
    { name: 'output-styles' },
    { name: 'rules' },
    { name: 'file-history' },
    { name: 'todos' },
    { name: 'tasks' }
  ],
  codex: [
    { name: 'sessions', create: true },
    { name: 'archived_sessions', create: true },
    { name: 'skills', create: true },
    { name: 'config.toml' },
    { name: 'AGENTS.md' },
    { name: 'AGENTS.override.md' },
    { name: 'plugins' },
    { name: 'prompts' },
    { name: 'rules' },
    { name: 'hooks' },
    { name: 'hooks.json' }
  ]
}

const lstat = (p: string) => {
  try {
    return lstatSync(p)
  } catch {
    return null
  }
}
const isEmptyDir = (p: string): boolean => {
  try {
    return readdirSync(p).length === 0
  } catch {
    return false
  }
}

function link(target: string, path: string): boolean {
  const dir = statSync(target).isDirectory()
  try {
    symlinkSync(target, path, process.platform === 'win32' ? (dir ? 'junction' : 'file') : undefined)
    return true
  } catch {
    // Windows without developer mode: file links are not allowed, a hard link is
    if (dir || process.platform !== 'win32') return false
    try {
      linkSync(target, path)
      return true
    } catch {
      return false
    }
  }
}

/** Does the entry in the account folder lead to the main folder? */
function isShared(target: string, path: string): boolean {
  const st = lstat(path)
  if (!st) return false
  if (st.isSymbolicLink()) return resolve(dirname(path), readlinkSync(path)).replace(/[\\/]+$/, '') === target
  const t = lstat(target)
  return !!t && st.isFile() && st.ino !== 0 && st.ino === t.ino && st.dev === t.dev
}

/**
 * Creates the folder and its links, or repairs them. Own files of the account are never replaced; they are returned by
 * name, so the settings can show that this account does not share them.
 */
export function prepareAccountDir(harness: HarnessId, dir: string, main = mainDir(harness)): string[] {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const own: string[] = []
  for (const { name, create } of SHARED[harness] ?? []) {
    const target = join(main, name)
    const path = join(dir, name)
    if (create && !existsSync(target)) mkdirSync(target, { recursive: true, mode: 0o700 })
    if (isShared(target, path)) {
      if (!existsSync(target)) unlinkSync(path) // removed in the main folder
      continue
    }
    const st = lstat(path)
    if (st?.isDirectory() && isEmptyDir(path)) rmSync(path, { recursive: true })
    else if (st) {
      own.push(name)
      continue
    }
    if (existsSync(target) && !link(target, path)) own.push(name)
  }
  return own
}

/** Shared entries this account keeps for itself; only looks, changes nothing. */
export function ownEntries(harness: HarnessId, dir: string, main = mainDir(harness)): string[] {
  return (SHARED[harness] ?? []).map((s) => s.name).filter((name) => lstat(join(dir, name)) && !isShared(join(main, name), join(dir, name)))
}

/** Deletes an account folder without following links. false = it holds chats of its own and was kept. */
export function removeAccountDir(harness: HarnessId, dir: string): boolean {
  // Only folders Alraune created itself
  if (dirname(dirname(dir)) !== accountsRoot()) return false
  if (!lstat(dir)) return true
  const ownChats = (harness === 'codex' ? ['sessions', 'archived_sessions'] : ['projects']).some((n) => lstat(join(dir, n))?.isDirectory() && !isEmptyDir(join(dir, n)))
  if (ownChats) return false
  for (const n of readdirSync(dir)) if (lstat(join(dir, n))?.isSymbolicLink()) unlinkSync(join(dir, n))
  rmSync(dir, { recursive: true, force: true })
  return true
}

// ---------------------------------------------------------------------------------------------
// Codex: fill levels are only in the shared session logs, so remember which account wrote to a session last

const SESSION_ACCOUNTS_MAX = 500
type SessionAccounts = Record<string, { account: string; since: string }>

export function noteCodexSession(sessionId: string, accountId: string): void {
  if (!extraAccounts('codex').length) return
  const map = setting<SessionAccounts>(SESSION_ACCOUNTS_KEY, {})
  if (map[sessionId]?.account === accountId) return
  const entries = Object.entries({ ...map, [sessionId]: { account: accountId, since: new Date().toISOString() } })
  entries.sort((a, b) => a[1].since.localeCompare(b[1].since))
  getRepo().setSetting(SESSION_ACCOUNTS_KEY, Object.fromEntries(entries.slice(-SESSION_ACCOUNTS_MAX)))
}

export const codexSessionAccounts = (): SessionAccounts => setting<SessionAccounts>(SESSION_ACCOUNTS_KEY, {})

/** Folders besides the main one in which the CLIs may have left files (e.g. cleanup after an incognito chat). */
export const accountDirs = (harness: HarnessId): string[] => (ACCOUNT_HARNESSES.includes(harness) ? extraAccounts(harness).map((a) => a.dir) : [])

// ---------------------------------------------------------------------------------------------
// Account a thread ran under last: tells a switch between two messages from a normal follow-up

const lastKey = (threadId: string) => `threads.lastAccount.${threadId}`

export const lastRunAccount = (threadId: string, harness: HarnessId): string => setting<Partial<Record<HarnessId, string>>>(lastKey(threadId), {})[harness] ?? MAIN_ACCOUNT

/** Remembers the account of a run and pins the thread to it, so a later change of the default does not move the chat. */
export function noteThreadRun(threadId: string, harness: HarnessId, chosen: ThreadAccount): void {
  if (!extraAccounts(harness).length) return
  if (lastRunAccount(threadId, harness) !== chosen.accountId) getRepo().setSetting(lastKey(threadId), { ...setting(lastKey(threadId), {}), [harness]: chosen.accountId })
  if (chosen.source === 'default') setThreadAccount(threadId, harness, chosen.accountId)
}

/** The login is missing or expired: a fresh session would fail the same way. */
export const AUTH_ERROR_RE = /not logged in|log ?in|sign(ed)? in|authenticat|unauthorized|\b401\b|oauth|credential/i
