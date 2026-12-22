// Incognito chat: transient state only in the main process's memory.
//
// No entry in the database (no threads, messages, events, routing decisions), no project memory,
// no sync, no device switch. The UI only gets the state via emitToWindows (not via the bus).
// The harness runs in the adapters' read-only coordinator mode without Leitstand MCP, connectors, skills and plugins in
// its own temp folder. Follow-up messages resume the CLI's session (resumeSessionId).
// For the crash case, <data folder>/incognito-pending.json only contains what is needed for cleanup (IDs and folders).
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { INCOGNITO_HARNESSES, type IncognitoChat, type IncognitoMessage } from '@shared/api/incognito'
import { HARNESS_LABELS, type HarnessId } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'
import { emitToWindows } from '../bus'
import { getCtx } from '../context'
import { getAdapter, listHarnesses } from '../harness/registry'
import type { HarnessEvent, HarnessRun } from '../harness/types'
import { accountDirs, defaultAccount, runAccount } from '../harness/accounts'
import { incognitoRoot, isIncognitoCwd, removeIncognitoLeftovers, type CleanupEnv, type IncognitoLeftover } from './session-files'
import { t, userLanguageRule } from '@shared/i18n'

/** Rules for the incognito chat. A function: the language rule depends on the app language at the time of the run. */
function incognitoRules(): string {
  return `# Incognito chat (${PRODUCT_NAME})
- This is an incognito chat: it is not saved and is deleted after leaving. There is no project, no memory and no ${PRODUCT_NAME} tools.
- Reply directly in the chat. You can read and search the web, but not create files or run commands.
- ${userLanguageRule()}`
}

interface Chat {
  id: string
  harness: HarnessId
  model: string | null
  cwd: string
  sessionIds: string[]
  status: IncognitoChat['status']
  step: string | null
  messages: IncognitoMessage[]
  run: HarnessRun | null
  queue: string[]
  ended: boolean
  /** Resolves when no run is active anymore */
  idle: Promise<void>
}

const chats = new Map<string, Chat>()
let cleanupEnv: CleanupEnv = {}
let rootBase: string | null = null

/** Tests only: different HOME for cleanup, different folder for the work folders. */
export function setIncognitoForTests(opts: { cleanup?: CleanupEnv; tmpBase?: string | null }): void {
  cleanupEnv = opts.cleanup ?? {}
  rootBase = opts.tmpBase ?? null
}

const newId = (p: string) => `${p}_${randomBytes(8).toString('hex')}`

// ---------------------------------------------------------------------------------------------
// List of open incognito chats (only IDs and folders, no contents)

const pendingFile = () => join(getCtx().dataDir, 'incognito-pending.json')

export function readPending(): IncognitoLeftover[] {
  try {
    const j = JSON.parse(readFileSync(pendingFile(), 'utf8')) as { entries?: unknown }
    if (!Array.isArray(j.entries)) return []
    return j.entries.filter(
      (e): e is IncognitoLeftover =>
        !!e && typeof e.chatId === 'string' && typeof e.cwd === 'string' && INCOGNITO_HARNESSES.includes(e.harness) && Array.isArray(e.sessionIds) && e.sessionIds.every((x: unknown) => typeof x === 'string')
    )
  } catch {
    return []
  }
}

function writePending(entries: IncognitoLeftover[]): void {
  const file = pendingFile()
  const tmp = `${file}.${process.pid}.tmp`
  writeFileSync(tmp, JSON.stringify({ entries }), { mode: 0o600 })
  renameSync(tmp, file)
}

function rememberPending(c: Chat): void {
  const rest = readPending().filter((e) => e.chatId !== c.id)
  writePending([...rest, { chatId: c.id, harness: c.harness, cwd: c.cwd, sessionIds: [...c.sessionIds] }])
}

function forgetPending(chatId: string): void {
  writePending(readPending().filter((e) => e.chatId !== chatId))
}

/** Clean up; if it doesn't fully succeed, the entry stays for the next start. */
function cleanup(entry: IncognitoLeftover): boolean {
  const { failed } = removeIncognitoLeftovers(entry, { accountDirs: accountDirs(entry.harness), ...cleanupEnv })
  if (failed.length) console.warn(`[incognito] ${failed.length} file(s) not deleted, next attempt at startup`)
  return failed.length === 0
}

/** At startup: leftovers of incognito chats left behind by a crash or hard quit. Returns the count. */
export function cleanupLeftoverIncognito(): number {
  const entries = readPending().filter((e) => !chats.has(e.chatId))
  if (!entries.length) return 0
  const keep = entries.filter((e) => !cleanup(e))
  writePending([...keep, ...readPending().filter((e) => chats.has(e.chatId))])
  return entries.length
}

// ---------------------------------------------------------------------------------------------
// State to the windows

const snapshot = (c: Chat): IncognitoChat => ({ id: c.id, harness: c.harness, model: c.model, status: c.status, step: c.step, messages: c.messages.map((m) => ({ ...m })) })

const lastEmit = new Map<string, number>()
const emitTimers = new Map<string, ReturnType<typeof setTimeout>>()
function emit(c: Chat, now = false): void {
  if (c.ended) return
  const due = (lastEmit.get(c.id) ?? 0) + 60
  if (!now && Date.now() < due) {
    if (!emitTimers.has(c.id)) emitTimers.set(c.id, setTimeout(() => (emitTimers.delete(c.id), emit(c, true)), due - Date.now()))
    return
  }
  const t = emitTimers.get(c.id)
  if (t) clearTimeout(t)
  emitTimers.delete(c.id)
  lastEmit.set(c.id, Date.now())
  emitToWindows({ type: 'incognito.updated', chat: snapshot(c) })
}

function push(c: Chat, role: IncognitoMessage['role'], text: string, streaming = false): IncognitoMessage {
  const m: IncognitoMessage = { id: newId('im'), role, text, ...(streaming ? { streaming } : {}) }
  c.messages.push(m)
  return m
}

// ---------------------------------------------------------------------------------------------
// Run

async function pickHarness(wanted: HarnessId | null | undefined): Promise<HarnessId> {
  const list = await listHarnesses()
  const ok = (id: HarnessId) => {
    const h = list.find((x) => x.id === id)
    return !!h && h.installed && h.status === 'connected'
  }
  if (wanted) {
    if (!INCOGNITO_HARNESSES.includes(wanted)) throw new Error(t('{harness} is not available in the incognito chat yet', { harness: HARNESS_LABELS[wanted] }))
    if (!ok(wanted)) throw new Error(t('{harness} is not signed in', { harness: HARNESS_LABELS[wanted] }))
    return wanted
  }
  const first = INCOGNITO_HARNESSES.find(ok)
  if (!first) throw new Error(t('The incognito chat needs Claude Code, Codex or Grok – none of them is signed in'))
  return first
}

async function runOnce(c: Chat, prompt: string): Promise<void> {
  const adapter = getAdapter(c.harness)
  c.status = 'running'
  c.step = t('Thinking …')
  emit(c, true)
  let stream: IncognitoMessage | null = null
  let failed = false
  const run = adapter.start({
    threadId: `incognito:${c.id}`,
    projectId: `incognito:${c.id}`,
    location: { kind: 'local', cwd: c.cwd },
    prompt,
    systemContext: incognitoRules(),
    model: c.model,
    resumeSessionId: c.sessionIds.at(-1) ?? null,
    mcp: { url: '', token: '' },
    extraMcp: [],
    skills: [],
    // Read-only mode: no write tools, no commands, no MCP servers and hooks from the user configuration
    role: 'coordinator',
    account: runAccount(c.harness, defaultAccount(c.harness)),
    // Lives in the work folder and disappears with it, also during cleanup after a crash
    isolatedHome: join(c.cwd, '.leitstand-home')
  })
  c.run = run
  const handle = (e: HarnessEvent) => {
    switch (e.type) {
      case 'session':
        if (e.sessionId && !c.sessionIds.includes(e.sessionId)) {
          c.sessionIds.push(e.sessionId)
          // Record immediately: if the app crashes now, the next start cleans up the session
          rememberPending(c)
        }
        break
      case 'text':
        if (e.partial) {
          if (!stream) stream = push(c, 'assistant', '', true)
          stream.text += e.text
          c.step = t('Writing …')
        } else if (stream) {
          stream.text = e.text || stream.text
          delete stream.streaming
          stream = null
        } else if (e.text.trim()) push(c, 'assistant', e.text)
        break
      case 'tool_use':
        if (stream) {
          delete (stream as IncognitoMessage).streaming
          stream = null
        }
        push(c, 'tool', e.summary || e.name)
        c.step = e.summary || e.name
        break
      case 'result':
        if (stream) {
          if (e.text && !(stream as IncognitoMessage).text.trim()) (stream as IncognitoMessage).text = e.text
          delete (stream as IncognitoMessage).streaming
          stream = null
        } else if (e.text.trim()) {
          // Only if this turn hasn't shown an answer yet (Claude already sends the text once before)
          const lastUser = c.messages.map((m) => m.role).lastIndexOf('user')
          if (!c.messages.slice(lastUser + 1).some((m) => m.role === 'assistant')) push(c, 'assistant', e.text)
        }
        if (e.isError) failed = true
        break
      case 'error':
        push(c, 'error', e.message)
        failed = true
        break
      case 'limit':
        push(c, 'error', e.message)
        failed = true
        break
      case 'retry':
        c.step = t('Retrying the connection …')
        break
      default:
        break
    }
    emit(c)
  }
  try {
    for await (const e of run.events) {
      if (c.ended) break
      handle(e)
    }
  } catch (err) {
    push(c, 'error', t('Run cancelled: {error}', { error: (err as Error).message }))
    failed = true
  } finally {
    const open = stream as IncognitoMessage | null
    if (open) delete open.streaming
    c.run = null
    c.status = failed ? 'failed' : 'idle'
    c.step = null
    emit(c, true)
  }
}

function launch(c: Chat, prompt: string): void {
  let done!: () => void
  c.idle = new Promise((r) => (done = r))
  void (async () => {
    let next: string | null = prompt
    try {
      while (next && !c.ended) {
        await runOnce(c, next)
        const waiting = c.queue.splice(0)
        next = waiting.length ? waiting.join('\n\n') : null
      }
    } catch (err) {
      console.error('[incognito] Run failed:', (err as Error).message)
    } finally {
      done()
    }
  })()
}

// ---------------------------------------------------------------------------------------------
// Public (IPC)

export async function startIncognito(input: { prompt: string; harness?: HarnessId | null; model?: string | null }): Promise<IncognitoChat> {
  const prompt = String(input?.prompt ?? '').trim()
  if (!prompt) throw new Error(t('Empty message'))
  const harness = await pickHarness(input.harness ?? null)
  const root = incognitoRoot(rootBase ?? tmpdir())
  mkdirSync(root, { recursive: true, mode: 0o700 })
  // Canonical path (macOS: /var → /private/var), as the CLI sees it and names its storage after it
  const cwd = realpathSync(mkdtempSync(join(realpathSync(root), 'ink_')))
  if (!isIncognitoCwd(cwd)) throw new Error(t('The working folder for the incognito chat could not be created'))
  const c: Chat = {
    id: cwd.split('/').pop()!,
    harness,
    model: typeof input.model === 'string' && input.model ? input.model : null,
    cwd,
    sessionIds: [],
    status: 'running',
    step: null,
    messages: [],
    run: null,
    queue: [],
    ended: false,
    idle: Promise.resolve()
  }
  chats.set(c.id, c)
  rememberPending(c)
  push(c, 'user', prompt)
  launch(c, prompt)
  return snapshot(c)
}

export function sendIncognito(chatId: string, text: string): void {
  const c = chats.get(chatId)
  if (!c || c.ended) throw new Error(t('The incognito chat has ended'))
  const prompt = String(text ?? '').trim()
  if (!prompt) return
  push(c, 'user', prompt)
  if (c.run) {
    c.queue.push(prompt)
    emit(c, true)
    return
  }
  launch(c, prompt)
}

export async function stopIncognito(chatId: string): Promise<void> {
  const c = chats.get(chatId)
  if (!c) return
  c.queue.length = 0
  await c.run?.stop().catch(() => undefined)
}

export function getIncognito(chatId: string): IncognitoChat | null {
  const c = chats.get(chatId)
  return c && !c.ended ? snapshot(c) : null
}

/** Leave the chat: end the run, delete session files and work folder, forget the state. */
export async function endIncognito(chatId: string): Promise<void> {
  const c = chats.get(chatId)
  if (!c) {
    // Unknown (e.g. after a main process restart): if it's still in the list, clean up now
    const entry = readPending().find((e) => e.chatId === chatId)
    if (entry && cleanup(entry)) forgetPending(chatId)
    return
  }
  c.ended = true
  c.queue.length = 0
  const timer = emitTimers.get(chatId)
  if (timer) clearTimeout(timer)
  emitTimers.delete(chatId)
  lastEmit.delete(chatId)
  await c.run?.stop().catch(() => undefined)
  // Delete only after the process has ended: otherwise the CLI rewrites its session file afterwards
  await Promise.race([c.idle, new Promise((r) => setTimeout(r, 5000))])
  c.messages.length = 0
  chats.delete(chatId)
  if (cleanup({ chatId: c.id, harness: c.harness, cwd: c.cwd, sessionIds: c.sessionIds })) forgetPending(chatId)
  else rememberPending(c)
}

/** On app quit: leave all open incognito chats. */
export async function endAllIncognito(): Promise<void> {
  await Promise.all([...chats.keys()].map((id) => endIncognito(id).catch(() => undefined)))
}

export const incognitoCount = (): number => chats.size
