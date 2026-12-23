// App control via macOS accessibility: list apps, bring to front, read the UI tree, press elements, type.
// Flow of every action: 1. only CHECK the accessibility permission (never request it) – if it is missing, a clear refusal plus
// a "Permission missing" card in the thread. 2. Permission card per app (once / for the thread / always for the project / deny).
// 3. Execution via the Swift helper (ax-backend.ts). 4. Activity card in the thread.
// Without Electron: the permission check is set in registerBrowserIpc() (setTrustCheck).
import type { PermissionCardView } from '@shared/permission-card'
import { execFileSync } from 'node:child_process'
import type { AppControlAction, AppControlGrant, AppControlStatus } from '@shared/api/browser'
import { getRepo } from '../context'
import { nowIso } from '../db/db'
import { requestDecisionAndWait } from '../mcp/tools'
import { recordAppAction, recordAppControlActivity } from './activity'
import { runAx, type AxRequest, type AxResponse } from './ax-backend'
import { PRODUCT_NAME } from '@shared/brand'
import { t } from '@shared/i18n'

/** Formerly for actions not yet built; kept for older imports. */
export class NotBuiltError extends Error {
  constructor(what: string) {
    super(`${what}: not built yet.`)
  }
}

/** Refused: permission missing or the user said no. */
export class AppControlDenied extends Error {}
/** App that is blocked on principle (Leitstand itself, terminals, security and password apps, AI desktop apps). */
export class AppControlBlocked extends AppControlDenied {}
/** Expected error of an action (app not running, element gone …), the message goes to the harness as is. */
export class AppControlToolError extends Error {}

export const SETTINGS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility'
export const SETTINGS_PATH_EN = 'System Settings → Privacy & Security → Accessibility → turn on {product}'
/** Where the user grants the permission, in the app language. */
export function settingsPath(): string {
  return t(SETTINGS_PATH_EN, { product: PRODUCT_NAME })
}

/** Checks the accessibility permission. Must check WITHOUT prompting (isTrustedAccessibilityClient(false)). */
export type TrustCheck = () => boolean

let trustCheck: TrustCheck | null = null
let platform: string = process.platform

export function setTrustCheck(fn: TrustCheck | null, plat: string = process.platform): void {
  trustCheck = fn
  platform = plat
}

/** Pure evaluation, testable. */
export function describeAppControl(input: { platform: string; trusted: boolean | null }): AppControlStatus {
  const supported = input.platform === 'darwin'
  const missing: string[] = []
  if (!supported) missing.push(t('App control is only available on macOS.'))
  else if (input.trusted === null) missing.push(t('The permission cannot be checked in this environment.'))
  else if (!input.trusted) missing.push(t('{product} does not have the Accessibility permission. The user has to grant it: {path}.', { product: PRODUCT_NAME, path: settingsPath() }))
  return { supported, trusted: supported && input.trusted === true, missing, actionsBuilt: true }
}

export function appControlStatus(): AppControlStatus {
  let trusted: boolean | null = null
  if (platform === 'darwin' && trustCheck) {
    try {
      trusted = trustCheck()
    } catch {
      trusted = null
    }
  }
  return describeAppControl({ platform, trusted })
}

export function formatAppControlStatus(s: AppControlStatus): string {
  const head = !s.supported ? t('App control: not available.') : s.trusted ? t('App control: permission granted, ready.') : t('App control: permission missing.')
  return [head, ...s.missing.map((m) => `- ${m}`)].join('\n')
}

// ---------- Types ----------

export interface AppInfo {
  name: string
  bundleId: string | null
  pid: number
  active?: boolean
  hidden?: boolean
  /** Blocked on principle (Leitstand itself, terminals, password apps …). */
  blocked?: boolean
}

export interface AxNode {
  /** Path to the element: first link = window index (0, 1 …) or "m" (menu bar), then child indices, e.g. "0/3/1". */
  path: string
  role: string
  subrole?: string
  title?: string | null
  value?: string | null
  secure?: boolean
  enabled?: boolean
  focused?: boolean
  /** More children beyond the depth (read again with path). */
  more?: number
  children: AxNode[]
}

export interface AppControlScope {
  projectId: string
  threadId: string | null
}

// ---------- Hard blocks ----------
// Independent of any grant, not even offered as a permission card: otherwise the project's permissions could be
// bypassed (shell in a terminal, clicking grants in Leitstand itself, System Settings, passwords).

export const BLOCKED_MESSAGE = `${PRODUCT_NAME} never controls this app.`
const blockedText = () => t('{product} never controls this app.', { product: PRODUCT_NAME })

/** Bundle IDs (lowercase); blocked on equality or as a prefix before a dot (e.g. com.github.electron.helper). */
export const BLOCKED_BUNDLE_IDS = [
  // Leitstand itself (built and in the dev run)
  'io.spacelane.leitstand',
  'com.github.electron',
  // Terminals and shells
  'com.apple.terminal',
  'com.googlecode.iterm2',
  'dev.warp',
  'com.mitchellh.ghostty',
  'net.kovidgoyal.kitty',
  'org.alacritty',
  'io.alacritty',
  'com.github.wez.wezterm',
  'co.zeit.hyper',
  // Automation and system
  'com.apple.scripteditor2',
  'com.apple.automator',
  'com.apple.systempreferences',
  'com.apple.settings',
  'com.apple.keychainaccess',
  // Passwords
  'com.apple.passwords',
  'com.1password',
  'com.agilebits',
  'com.nordpass',
  'com.nordsec.nordpass',
  'com.bitwarden',
  'com.8bit.bitwarden',
  // AI desktop apps (Claude, ChatGPT/Codex)
  'com.anthropic',
  'com.openai'
]

/** Names (lowercase), in case an app runs without or with an unknown bundle ID. */
export const BLOCKED_APP_NAMES = [
  'alraune',
  'konrad',
  'leitstand',
  'electron',
  'terminal',
  'iterm',
  'iterm2',
  'warp',
  'ghostty',
  'kitty',
  'alacritty',
  'wezterm',
  'hyper',
  'script editor',
  'skripteditor',
  'automator',
  'systemeinstellungen',
  'system settings',
  'system preferences',
  'schlüsselbundverwaltung',
  'keychain access',
  'passwörter',
  'passwords',
  '1password',
  '1password 7',
  'nordpass',
  'bitwarden',
  'claude',
  'chatgpt',
  'codex'
]

/** Leitstand itself: own PID and all child processes (Electron helpers, launched programs), own bundle IDs. */
export interface SelfInfo {
  pids: Set<number>
  bundleIds: string[]
}

/** From `ps -A -o pid=,ppid=`: all descendants of root (incl. root). Pure, testable. */
export function descendantPids(root: number, psOutput: string): Set<number> {
  const children = new Map<number, number[]>()
  for (const line of psOutput.split('\n')) {
    const [pid, ppid] = line.trim().split(/\s+/).map(Number)
    if (!Number.isFinite(pid) || !Number.isFinite(ppid)) continue
    const list = children.get(ppid) ?? []
    list.push(pid)
    children.set(ppid, list)
  }
  const out = new Set<number>([root])
  const stack = [root]
  while (stack.length) for (const c of children.get(stack.pop()!) ?? []) if (!out.has(c)) (out.add(c), stack.push(c))
  return out
}

function defaultSelfInfo(): SelfInfo {
  let pids = new Set<number>([process.pid])
  try {
    pids = descendantPids(process.pid, execFileSync('/bin/ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8', timeout: 5000 }))
  } catch {
    /* only own PID */
  }
  return { pids, bundleIds: [] }
}

let selfInfoProvider: () => SelfInfo = defaultSelfInfo

/** For tests only. */
export function setSelfInfoProviderForTests(fn: (() => SelfInfo) | null): void {
  selfInfoProvider = fn ?? defaultSelfInfo
}

const bundleBlocked = (id: string, list: string[]) => list.some((b) => id === b || id.startsWith(`${b}.`))

/**
 * Why an app is blocked (null = not blocked). apps = current list: the bundle ID of the own process is learned
 * from it (e.g. a renamed Electron bundle ID in the dev run), so that its helpers are blocked too.
 */
export function blockReason(app: Pick<AppInfo, 'name' | 'bundleId' | 'pid'>, self: SelfInfo, apps: AppInfo[] = []): 'self' | 'blocked' | null {
  const ownIds = [...self.bundleIds, ...apps.filter((a) => self.pids.has(a.pid) && a.bundleId).map((a) => a.bundleId!.toLowerCase())]
  const id = app.bundleId?.toLowerCase() ?? null
  if (self.pids.has(app.pid) || (id && bundleBlocked(id, ownIds))) return 'self'
  if (id && bundleBlocked(id, BLOCKED_BUNDLE_IDS)) return 'blocked'
  if (BLOCKED_APP_NAMES.includes(app.name.trim().toLowerCase())) return 'blocked'
  return null
}

function assertNotBlocked(scope: AppControlScope | null, app: Pick<AppInfo, 'name' | 'bundleId' | 'pid'>, apps: AppInfo[] = []): void {
  const why = blockReason(app, selfInfoProvider(), apps)
  if (!why) return
  if (scope) recordAppAction(scope, { action: 'blocked', app: app.name, detail: blockedText() })
  throw new AppControlBlocked(`${BLOCKED_MESSAGE} (${app.name}${why === 'self' ? ` – this is ${PRODUCT_NAME} itself` : ''}) Do not retry and do not look for other ways.`)
}

// ---------- Permissions ----------

/** Answer options of the app card; order = option IDs o1..o4. */
export const APP_OPTIONS = ['Allow once', 'Allow for this thread', 'Always allow for this project', 'Deny'] as const
export type AppChoice = 'once' | 'thread' | 'always' | 'deny'

export function appChoiceFromAnswer(answer: string): AppChoice {
  const a = answer.trim()
  const is = (i: number) => a === `o${i + 1}` || a === APP_OPTIONS[i] || a === t(APP_OPTIONS[i])
  if (is(0)) return 'once'
  if (is(1)) return 'thread'
  if (is(2)) return 'always'
  return 'deny' // o4 and free text
}

/** Key of an app: bundle ID, otherwise name in lowercase. */
export function appKey(app: Pick<AppInfo, 'name' | 'bundleId'> | string): string {
  return typeof app === 'string' ? app.trim().toLowerCase() : (app.bundleId ?? app.name).trim().toLowerCase()
}

const threadAllowKey = (threadId: string, key: string) => `appControl.allow.${threadId}.${key}`

export function hasAppGrant(projectId: string, key: string): boolean {
  return !!getRepo().db.prepare('SELECT 1 FROM app_control_grants WHERE project_id = ? AND app = ?').get(projectId, key)
}

function addAppGrant(projectId: string, key: string, label: string, createdBy: string | null): void {
  getRepo()
    .db.prepare('INSERT OR IGNORE INTO app_control_grants (project_id, app, label, created_at, created_by) VALUES (?, ?, ?, ?, ?)')
    .run(projectId, key, label, nowIso(), createdBy)
}

export function listAppGrants(projectId: string): AppControlGrant[] {
  const rows = getRepo().db.prepare('SELECT * FROM app_control_grants WHERE project_id = ? ORDER BY label').all(projectId) as Array<{
    project_id: string
    app: string
    label: string
    created_at: string
    created_by: string | null
  }>
  return rows.map((r) => ({ projectId: r.project_id, app: r.app, label: r.label, createdAt: r.created_at, createdBy: r.created_by }))
}

export function revokeAppGrant(projectId: string, key: string): void {
  getRepo().db.prepare('DELETE FROM app_control_grants WHERE project_id = ? AND app = ?').run(projectId, key)
}

const pendingAsks = new Map<string, Promise<AppChoice>>()

function who(scope: AppControlScope): string {
  const th = scope.threadId ? getRepo().getThread(scope.threadId) : null
  return th ? t('Thread “{title}”', { title: th.title }) : t('The coordinator')
}

/** Only check the permission; if it is missing: "Permission missing" card in the thread and a clear refusal. */
export function ensureTrusted(scope: AppControlScope | null): void {
  const status = appControlStatus()
  if (status.supported && status.trusted) return
  if (scope) recordAppControlActivity(scope, status)
  throw new AppControlDenied(
    `${formatAppControlStatus(status)}\nApp control is off until the user grants the permission. Do not retry and do not look for other ways.`
  )
}

/**
 * Permission card before an app is used: "Thread X wants to control the app "Y": <action>".
 * Checks the accessibility permission beforehand (without prompting).
 */
export async function ensureAppControlAllowed(scope: AppControlScope, app: string | AppInfo, action: string, signal?: AbortSignal): Promise<void> {
  ensureTrusted(scope)
  // Never offer blocked apps as a permission card
  assertNotBlocked(scope, typeof app === 'string' ? { name: app, bundleId: null, pid: -1 } : app)
  const label = typeof app === 'string' ? app : app.name
  const key = appKey(app)
  const repo = getRepo()
  if (hasAppGrant(scope.projectId, key)) return
  if (scope.threadId && repo.getSetting<boolean>(threadAllowKey(scope.threadId, key), false)) return
  const askKey = `${scope.threadId ?? `project:${scope.projectId}`}|${key}|${action}`
  let p = pendingAsks.get(askKey)
  if (!p) {
    p = requestDecisionAndWait(
      {
        projectId: scope.projectId,
        threadId: scope.threadId,
        kind: 'permission',
        question: t('{who} wants to control the app “{app}”: {action}', { who: who(scope), app: label, action }),
        options: APP_OPTIONS.map((o) => t(o)),
        meta: { appControl: true, app: label, appKey: key, action, card: { title: t('Control app “{app}”', { app: label }), target: action } satisfies PermissionCardView }
      },
      signal
    )
      .then((r) => {
        const choice = appChoiceFromAnswer(r.answer)
        if (choice === 'thread' && scope.threadId) repo.setSetting(threadAllowKey(scope.threadId, key), true)
        if (choice === 'always') addAppGrant(scope.projectId, key, label, scope.threadId ? `thread:${scope.threadId}` : 'coordinator')
        return choice
      })
      .finally(() => pendingAsks.delete(askKey))
    pendingAsks.set(askKey, p)
  }
  const choice = await p
  if (choice === 'deny') {
    recordAppAction(scope, { action: 'blocked', app: label, detail: t('denied: {action}', { action }) })
    throw new AppControlDenied(`Denied by the user: ${label} – ${action}. Do not retry unless the user asks for it.`)
  }
}

// ---------- Execution ----------

async function call(req: AxRequest, scope: AppControlScope | null): Promise<AxResponse> {
  const r = await runAx(req)
  if (r.error === 'not_trusted') {
    // The check in the main process said yes, the helper said no (e.g. permission just revoked)
    if (scope) recordAppControlActivity(scope, describeAppControl({ platform, trusted: false }))
    throw new AppControlDenied(`${t('App control: permission missing.')}\n- ${settingsPath()}.`)
  }
  if (r.error) throw new AppControlToolError(String(r.message ?? r.error))
  return r
}

function parseApps(r: AxResponse): AppInfo[] {
  const list = Array.isArray(r.apps) ? (r.apps as Array<Record<string, unknown>>) : []
  return list
    .filter((a) => typeof a.pid === 'number' && typeof a.name === 'string')
    .map((a) => ({ name: a.name as string, bundleId: typeof a.bundleId === 'string' ? a.bundleId : null, pid: a.pid as number, active: !!a.active, hidden: !!a.hidden }))
}

/** Finds a running app by bundle ID, name (exact, then prefix) or PID. */
export function matchApp(apps: AppInfo[], query: string): AppInfo | null {
  const q = query.trim().toLowerCase()
  if (!q) return null
  if (/^\d+$/.test(q)) return apps.find((a) => a.pid === Number(q)) ?? null
  return (
    apps.find((a) => a.bundleId?.toLowerCase() === q) ??
    apps.find((a) => a.name.toLowerCase() === q) ??
    apps.find((a) => a.name.toLowerCase().startsWith(q)) ??
    null
  )
}

async function resolveApp(scope: AppControlScope, query: string): Promise<AppInfo> {
  const apps = parseApps(await call({ op: 'list' }, scope))
  const app = matchApp(apps, query)
  if (!app)
    throw new AppControlToolError(
      `The app “${query}” is not running. ${PRODUCT_NAME} does not launch apps. Running apps: ${apps
        .map((a) => a.name)
        .slice(0, 30)
        .join(', ')}`
    )
  assertNotBlocked(scope, app, apps)
  return app
}

export async function listApps(scope: AppControlScope): Promise<AppInfo[]> {
  ensureTrusted(scope)
  const all = parseApps(await call({ op: 'list' }, scope))
  const self = selfInfoProvider()
  const apps = all.map((a) => ({ ...a, blocked: blockReason(a, self, all) !== null }))
  recordAppAction(scope, { action: 'list', app: null, detail: t('{count} apps', { count: apps.length }) })
  return apps
}

export function formatApps(apps: AppInfo[]): string {
  if (!apps.length) return 'No apps with windows found.'
  return ['Running apps (name · bundle ID · PID):', ...apps.map((a) => `- ${a.name} · ${a.bundleId ?? '–'} · ${a.pid}${a.active ? ' · frontmost' : ''}${a.hidden ? ' · hidden' : ''}${a.blocked ? ` · blocked (${PRODUCT_NAME} never controls it)` : ''}`)].join('\n')
}

export async function focusApp(scope: AppControlScope, query: string, signal?: AbortSignal): Promise<string> {
  ensureTrusted(scope)
  const app = await resolveApp(scope, query)
  await ensureAppControlAllowed(scope, app, t('bring to front'), signal)
  const r = await call({ op: 'focus', pid: app.pid }, scope)
  recordAppAction(scope, { action: 'focus', app: app.name })
  return r.ok ? `${app.name} is now frontmost.` : `${app.name} could not be brought to the front (macOS refused).`
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** UI tree as indented text: "[0/3/1] AXButton "OK" = value". */
export function formatTree(appName: string, roots: AxNode[], truncated: boolean): string {
  const lines: string[] = [`UI tree of ${appName} (path in square brackets for app_click / app_type):`]
  const walk = (n: AxNode, depth: number) => {
    const parts = [`${'  '.repeat(depth)}[${n.path}] ${n.role}${n.subrole ? `/${n.subrole}` : ''}`]
    if (n.title) parts.push(`“${clip(n.title, 100)}”`)
    if (n.secure) parts.push('(password field)')
    else if (n.value) parts.push(`= ${JSON.stringify(clip(n.value, 120))}`)
    if (n.enabled === false) parts.push('(disabled)')
    if (n.focused) parts.push('(focused)')
    if (n.more) parts.push(`(+${n.more} children, load them with path)`)
    lines.push(parts.join(' '))
    for (const c of n.children ?? []) walk(c, depth + 1)
  }
  roots.forEach((r) => walk(r, 0))
  if (!roots.length) lines.push('(no windows – bring the app to the front with app_focus)')
  if (truncated) lines.push('… truncated. Read a subtree with path.')
  return lines.join('\n')
}

export async function axTree(
  scope: AppControlScope,
  query: string,
  opts: { path?: string; maxDepth?: number } = {},
  signal?: AbortSignal
): Promise<string> {
  ensureTrusted(scope)
  const app = await resolveApp(scope, query)
  await ensureAppControlAllowed(scope, app, t('read UI elements'), signal)
  const r = await call({ op: 'tree', pid: app.pid, path: opts.path, maxDepth: opts.maxDepth }, scope)
  const roots = (Array.isArray(r.roots) ? r.roots : []) as AxNode[]
  recordAppAction(scope, { action: 'tree', app: app.name, detail: opts.path ? t('{count} elements from {path}', { count: typeof r.count === 'number' ? r.count : '?', path: opts.path }) : t('{count} elements', { count: typeof r.count === 'number' ? r.count : '?' }) })
  return formatTree(app.name, roots, !!r.truncated)
}

const PATH_RE = /^(m|\d+)(\/\d+)*$/

function checkPath(path: string): string {
  const p = path.trim()
  if (!PATH_RE.test(p)) throw new AppControlToolError(`Invalid path “${path}” – take paths from app_ui_tree, e.g. "0/3/1" or "m/2".`)
  return p
}

export async function axPress(scope: AppControlScope, query: string, path: string, signal?: AbortSignal): Promise<string> {
  ensureTrusted(scope)
  const p = checkPath(path)
  const app = await resolveApp(scope, query)
  await ensureAppControlAllowed(scope, app, t('press element {path}', { path: p }), signal)
  const r = await call({ op: 'press', pid: app.pid, path: p }, scope)
  const what = `${r.role ?? 'Element'}${typeof r.title === 'string' && r.title ? ` “${clip(r.title, 60)}”` : ''}`
  recordAppAction(scope, { action: 'click', app: app.name, detail: `[${p}] ${what}` })
  return `Pressed: [${p}] ${what} in ${app.name}. Read app_ui_tree again afterwards.`
}

export async function axType(
  scope: AppControlScope,
  query: string,
  text: string,
  opts: { path?: string; submit?: boolean } = {},
  signal?: AbortSignal
): Promise<string> {
  ensureTrusted(scope)
  const p = opts.path ? checkPath(opts.path) : undefined
  const app = await resolveApp(scope, query)
  const where = p ? `field ${p}` : 'focused field'
  const vars = { path: p ?? '', text: clip(text, 60) }
  const action = p
    ? opts.submit ? t('type into field {path}: “{text}” and press Enter', vars) : t('type into field {path}: “{text}”', vars)
    : opts.submit ? t('type into the focused field: “{text}” and press Enter', vars) : t('type into the focused field: “{text}”', vars)
  await ensureAppControlAllowed(scope, app, action, signal)
  const r = await call({ op: 'type', pid: app.pid, path: p, text, submit: !!opts.submit }, scope)
  recordAppAction(scope, { action: 'type', app: app.name, detail: `${p ? `[${p}] ` : ''}“${clip(text, 40)}”${opts.submit ? ' + Enter' : ''}` })
  return `Typed into ${app.name} (${where}${r.how === 'keys' ? ', via key presses' : ''})${opts.submit ? ', pressed Enter' : ''}.`
}

/** Only for types in activity cards. */
export type { AppControlAction }
