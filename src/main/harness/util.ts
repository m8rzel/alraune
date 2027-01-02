// Shared building blocks of the adapters: line buffer, event queue, process start with JSONL output,
// search for CLI binaries and short summaries of tool calls.
// No Electron dependency (loaded in tests).
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import { planRemoteRun, type RemoteRunPlan, targetOf } from '../locations/remote'
import type { HarnessEvent, HarnessRun, ToolImage, WorkLocation } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'
import { lowerPriority, runLimitsEnv } from '../load/run-limits'
import { withKillShims } from '../permissions/kill-guard'
import { ownTool } from '@shared/tool-labels'

/** Splits a byte/text stream into complete lines; incomplete remainders stay until the next chunk. */
export class LineSplitter {
  private rest = ''
  push(chunk: string): string[] {
    const text = this.rest + chunk
    const parts = text.split(/\r?\n/)
    this.rest = parts.pop() ?? ''
    return parts.filter((l) => l.trim().length > 0)
  }
  /** At the end: remaining (possibly incomplete) line. */
  flush(): string[] {
    const r = this.rest
    this.rest = ''
    return r.trim() ? [r] : []
  }
}

/** Parse the JSON of a line without throwing. */
export function parseJsonLine(line: string): Record<string, any> | null {
  const t = line.trim()
  if (!t.startsWith('{')) return null
  try {
    const v = JSON.parse(t)
    return v && typeof v === 'object' ? (v as Record<string, any>) : null
  } catch {
    return null
  }
}

/** Simple asynchronous queue as an AsyncIterable. */
export class AsyncQueue<T> implements AsyncIterable<T> {
  private items: T[] = []
  private waiting: Array<(r: IteratorResult<T>) => void> = []
  private closed = false
  push(item: T): void {
    if (this.closed) return
    const w = this.waiting.shift()
    if (w) w({ value: item, done: false })
    else this.items.push(item)
  }
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const w of this.waiting.splice(0)) w({ value: undefined as never, done: true })
  }
  get isClosed(): boolean {
    return this.closed
  }
  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: () => {
        if (this.items.length) return Promise.resolve({ value: this.items.shift()!, done: false })
        if (this.closed) return Promise.resolve({ value: undefined as never, done: true })
        return new Promise((resolve) => this.waiting.push(resolve))
      }
    }
  }
}

/** Folders where CLIs typically live. Apps started from the Finder only have a sparse PATH. */
export function searchPath(): string[] {
  const home = homedir()
  const extra = [
    join(home, '.local/bin'),
    join(home, '.claude/local'),
    join(home, '.npm-global/bin'),
    join(home, '.bun/bin'),
    join(home, '.opencode/bin'),
    join(home, '.grok/bin'),
    join(home, '.volta/bin'),
    join(home, 'Library/pnpm'),
    join(home, '.orbstack/bin'),
    '/Applications/Docker.app/Contents/Resources/bin',
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
    '/bin'
  ]
  const fromEnv = (process.env.PATH ?? '').split(delimiter).filter(Boolean)
  if (process.platform === 'win32') {
    // Windows: npm shims (%APPDATA%\npm), user installations (Claude installer: %USERPROFILE%\.local\bin)
    const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming')
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    const win = [join(home, '.local', 'bin'), join(appData, 'npm'), join(home, '.bun', 'bin'), join(home, '.opencode', 'bin'), join(home, '.grok', 'bin'), join(local, 'Volta', 'bin'), join(local, 'pnpm')]
    return [...new Set([...fromEnv, ...win])]
  }
  return [...new Set([...fromEnv, ...extra])]
}

/** Extensions under which Windows finds a program (.exe before npm shims .cmd); otherwise only the name itself. */
export function binaryNames(name: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32' || /\.(exe|cmd|bat|com)$/i.test(name)) return [name]
  return ['.exe', '.cmd', '.bat', '.com'].map((e) => name + e)
}

/** Target script of an npm shim (cmd-shim: "%_prog%" "%dp0%\node_modules\…\cli.js" %*), otherwise null. */
export function npmShimTarget(shimPath: string, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): string | null {
  let text: string
  try {
    text = read(shimPath)
  } catch {
    return null
  }
  const m = /"%(?:~)?dp0%\\?([^"%]+\.(?:js|cjs|mjs))"\s+%\*/i.exec(text)
  return m ? join(dirname(shimPath), m[1].replace(/\\/g, sep)) : null
}

/** Put an argument for cmd.exe /s /c in quotes. */
function cmdQuote(a: string): string {
  return `"${a.replace(/"/g, '""')}"`
}

/**
 * Startable command. Windows doesn't start .cmd/.bat (npm shims like codex.cmd, gemini.cmd) without a shell (Node: EINVAL).
 * An npm shim therefore runs directly with node (clean process tree, no quoting via cmd.exe); without node via cmd.exe.
 * Unchanged on macOS and Linux.
 */
export function launchable(cmd: string, args: string[], platform: NodeJS.Platform = process.platform): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(cmd)) return { cmd, args }
  const script = npmShimTarget(cmd)
  const node = script ? findBinary('node') : null
  if (script && node) return { cmd: node, args: [script, ...args] }
  return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[cmd, ...args].map(cmdQuote).join(' ')}"`], windowsVerbatimArguments: true }
}

/** PATH value for child processes (so that e.g. node/git/npx are found). */
export function childPathEnv(): string {
  return searchPath().join(delimiter)
}

/** User-chosen paths per program name (e.g. claude → /opt/…/claude), set from the settings. */
const binaryOverrides = new Map<string, string>()

/** Set a custom path for a program (null = search in PATH again). */
export function setBinaryOverride(name: string, path: string | null): void {
  if (path) binaryOverrides.set(name, path)
  else binaryOverrides.delete(name)
}

/** Program names of real harness CLIs (see harness/binaries.ts BINARY_NAMES) */
const HARNESS_BINARIES = new Set(['claude', 'codex', 'gemini', 'opencode', 'grok'])

/**
 * Lock for test instances (LEITSTAND_TEST=1): harness CLIs only from LEITSTAND_FAKE_HARNESS_DIR (fake harness),
 * never from PATH or a stored path. Real runs only with explicit unlocking
 * LEITSTAND_ALLOW_REAL_HARNESS=1. Returns undefined if the lock doesn't apply.
 */
export function testHarnessBinary(name: string, env: NodeJS.ProcessEnv = process.env): string | null | undefined {
  if (env.LEITSTAND_TEST !== '1' || env.LEITSTAND_ALLOW_REAL_HARNESS === '1' || !HARNESS_BINARIES.has(name)) return undefined
  const dir = env.LEITSTAND_FAKE_HARNESS_DIR
  if (!dir || !isAbsolute(dir)) return null
  const p = join(dir, name)
  try {
    accessSync(p, constants.X_OK)
    return p
  } catch {
    return null
  }
}

/** Check the command before starting: in test instances never a real harness CLI (not even via the "claude" fallback from PATH) */
export function guardHarnessCmd(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const t = testHarnessBinary(basename(cmd), env)
  if (t === undefined || isTempFake(cmd)) return cmd
  if (t === null) throw new Error(`Test instance: real harness blocked (${basename(cmd)}); fake harness via LEITSTAND_FAKE_HARNESS_DIR`)
  return t
}

const TEMP_ROOTS = ['/private/var/folders', '/private/tmp', '/tmp', '/var/folders']

/** Fake CLI created by tests themselves in the temp folder (real CLIs are never there): allowed in test mode too */
function isTempFake(p: string): boolean {
  if (!isAbsolute(p)) return false
  try {
    const real = realpathSync(p)
    // Fixed temp roots (not $TMPDIR, which could point to $HOME or similar)
    return TEMP_ROOTS.some((r) => real.startsWith(r + sep))
  } catch {
    return false
  }
}

/** Searches for an executable: first a user-chosen path, then the extended PATH. */
export function findBinary(name: string): string | null {
  const own0 = binaryOverrides.get(name)
  if (own0 && testHarnessBinary(name) !== undefined && isTempFake(own0)) return own0
  const test = testHarnessBinary(name)
  if (test !== undefined) return test
  const own = binaryOverrides.get(name)
  if (own) {
    try {
      accessSync(own, constants.X_OK)
      return own
    } catch {
      /* chosen path not executable (anymore) – normal search */
    }
  }
  for (const dir of searchPath()) {
    for (const n of binaryNames(name)) {
      const p = join(dir, n)
      try {
        accessSync(p, constants.X_OK)
        return p
      } catch {
        /* continue */
      }
    }
  }
  return null
}

/** Runs a short command and returns stdout (or null on error/timeout). For detection only. */
export function runQuiet(cmd: string, args: string[], timeoutMs = 8000, env: Record<string, string | undefined> = {}): Promise<{ stdout: string; stderr: string; code: number } | null> {
  return new Promise((resolve) => {
    const l = launchable(cmd, args)
    execFile(l.cmd, l.args, { timeout: timeoutMs, env: { ...process.env, PATH: childPathEnv(), ...env }, maxBuffer: 1024 * 1024, windowsVerbatimArguments: l.windowsVerbatimArguments, windowsHide: true }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null)
      if (err && err.killed) return resolve(null)
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
      resolve({ stdout: String(stdout), stderr: String(stderr), code })
    })
  })
}

/** Extract the first version number from an output. */
export function extractVersion(s: string): string | null {
  const m = s.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)
  return m ? m[0] : null
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Human-readable short description of a tool call (for status line and compact message). */
export function summarizeToolUse(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const file = (i.file_path ?? i.path ?? i.filePath ?? i.absolute_path ?? i.notebook_path) as string | undefined
  const n = name.toLowerCase()
  const own = ownTool(name)
  if (own) return `${PRODUCT_NAME}: ${own}`
  if (name.startsWith('mcp__')) return `MCP: ${name.slice(5).replace('__', ' → ')}`
  if (n === 'bash' || n === 'shell' || n === 'run_shell_command' || n === 'command_execution') {
    const cmd = Array.isArray(i.command) ? i.command.join(' ') : String(i.command ?? i.cmd ?? '')
    return clip(`$ ${cmd.replace(/\s+/g, ' ').trim()}`, 140)
  }
  if (n === 'read' || n === 'read_file' || n === 'read_many_files') return file ? tr('Reads {file}', { file: basename(file) }) : tr('Reads files')
  if (n === 'write' || n === 'write_file') return file ? tr('Writes {file}', { file: basename(file) }) : tr('Writes file')
  if (n === 'edit' || n === 'multiedit' || n === 'replace' || n === 'notebookedit' || n === 'apply_patch' || n === 'patch')
    return file ? tr('Edits {file}', { file: basename(file) }) : tr('Edits files')
  if (n === 'grep' || n === 'search_file_content') return clip(tr('Searches “{pattern}”', { pattern: String(i.pattern ?? i.query ?? '') }), 120)
  if (n === 'glob' || n === 'list' || n === 'list_directory' || n === 'ls') return clip(tr('Lists {pattern}', { pattern: String(i.pattern ?? i.path ?? '') }).trim(), 120)
  if (n === 'webfetch' || n === 'web_fetch') return clip(tr('Fetches {url}', { url: String(i.url ?? i.prompt ?? '') }), 140)
  if (n === 'websearch' || n === 'google_web_search' || n === 'web_search') return clip(tr('Searches the web: {query}', { query: String(i.query ?? '') }), 140)
  if (n === 'todowrite' || n === 'todo_list' || n === 'todowrite_tool' || n === 'write_todos') return tr('Updates the checklist')
  if (n === 'task' || n === 'agent') return clip(tr('Subtask: {task}', { task: String(i.description ?? i.prompt ?? '') }), 120)
  return name
}

const INTERPRETER_LABELS: [RegExp, string][] = [
  [/^python[\d.]*$/, 'Runs a Python script'],
  [/^(node|bun|deno|tsx|ts-node)$/, 'Runs a JavaScript script'],
  [/^ruby$/, 'Runs a Ruby script'],
  [/^perl$/, 'Runs a Perl script'],
  [/^(bash|sh|zsh)$/, 'Runs a shell script'],
  [/^osascript$/, 'Runs an AppleScript']
]

/** spawn reports ENOENT for a missing program and for a missing work folder alike; text for the latter, otherwise null. */
export function missingFolderText(cwd: string | undefined): string | null {
  return cwd && !existsSync(cwd) ? tr('The work folder {path} is missing.', { path: cwd }) : null
}

/** Is this step text (readableToolStep) a raw command rather than a description? */
export function isCommandStep(step: string): boolean {
  return step.startsWith(tr('Runs “{command}”', { command: '\0' }).split('\0')[0])
}

/**
 * Short, readable status text for the thread card (instead of the raw command including heredoc): the description the
 * harness sends along (Claude: description), otherwise "Führt ein Python-Skript aus" or the first line of the command.
 * The full command stays in the history (summarizeToolUse).
 */
export function readableToolStep(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const n = name.toLowerCase()
  if (!(n === 'bash' || n === 'shell' || n === 'run_shell_command' || n === 'command_execution')) return summarizeToolUse(name, input)
  const desc = typeof i.description === 'string' ? i.description.trim() : ''
  if (desc) return clip(desc.replace(/\s+/g, ' '), 120)
  let cmd = (Array.isArray(i.command) ? i.command.join(' ') : String(i.command ?? i.cmd ?? '')).trim()
  // Cut off the harness's shell wrapper (Codex: /bin/zsh -lc "…") so the actual program counts
  const wrap = cmd.match(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/)
  if (wrap) cmd = wrap[2].trim()
  const first = cmd.split('\n')[0].trim()
  const prog = (first.replace(/^(\w+=\S*\s+)*/, '').split(/\s+/)[0] ?? '').split('/').pop() ?? ''
  const inline = cmd.includes('\n') || /\s-[ce]\s/.test(first) || /<<-?\s*['"]?\w/.test(first)
  const label = INTERPRETER_LABELS.find(([re]) => re.test(prog))?.[1]
  if (label && inline) return tr(label)
  return clip(tr('Runs “{command}”', { command: first.replace(/\s*<<-?\s*['"]?\w+['"]?.*$/, '').replace(/\s+/g, ' ') }), 120)
}

/** Tools that change files → path, otherwise null. */
export function changedFileOf(name: string, input: unknown): string | null {
  const n = name.toLowerCase()
  if (!['write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'replace', 'edit_file'].includes(n)) return null
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const p = i.file_path ?? i.path ?? i.filePath ?? i.notebook_path
  return typeof p === 'string' ? p : null
}

/** Turn tool output into text (string, array of text blocks or object). */
export function toolOutputText(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' && 'text' in c ? String((c as any).text) : c?.type === 'image' ? '[Bild]' : ''))
      .filter(Boolean)
      .join('\n')
  // MCP result {content:[…]}: like a block array
  if (typeof content === 'object' && Array.isArray((content as any).content)) return toolOutputText((content as any).content)
  try {
    // Never put image blocks as Base64 into the text (it ends up in the DB message)
    return JSON.stringify(content, (_k, v) => (v && typeof v === 'object' && v.type === 'image' ? '[Bild]' : v))
  } catch {
    return String(content)
  }
}

/** At most this many images per tool result are taken over */
export const TOOL_IMAGES_MAX = 8

/** data:image/…;base64,… → ToolImage (otherwise null) */
export function imageFromDataUrl(url: unknown): ToolImage | null {
  if (typeof url !== 'string') return null
  const m = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(url.slice(0, 100))
  return m ? { mediaType: m[1].toLowerCase(), data: url.slice(m[0].length) } : null
}

/** A block as an image: Claude format {type:'image', source:{type:'base64', media_type, data}} or MCP format {type:'image', data, mimeType} */
function imageOfBlock(c: any): ToolImage | null {
  if (!c || typeof c !== 'object' || c.type !== 'image') return null
  const src = c.source
  if (src && typeof src === 'object' && src.type === 'base64' && typeof src.data === 'string')
    return { mediaType: String(src.media_type ?? src.mediaType ?? ''), data: src.data }
  if (typeof c.data === 'string') return { mediaType: String(c.mimeType ?? c.mime_type ?? c.mediaType ?? ''), data: c.data }
  return null
}

/**
 * Images from a tool output (array of blocks, also nested in content or as {content:[…]} as with
 * MCP results). Only Base64 blocks; URLs are not fetched.
 */
export function toolOutputImages(content: unknown): ToolImage[] {
  const out: ToolImage[] = []
  const walk = (v: unknown, depth: number): void => {
    if (out.length >= TOOL_IMAGES_MAX || depth > 4 || v == null || typeof v !== 'object') return
    if (Array.isArray(v)) {
      for (const c of v) walk(c, depth + 1)
      return
    }
    const img = imageOfBlock(v)
    if (img) out.push(img)
    else if (Array.isArray((v as any).content)) walk((v as any).content, depth + 1)
  }
  walk(content, 0)
  return out
}

/** Only attach images if there are any (events without an image stay unchanged) */
export function withImages<T extends object>(ev: T, images: ToolImage[]): T & { images?: ToolImage[] } {
  return images.length ? { ...ev, images } : ev
}

export interface JsonlRunOptions {
  cmd: string
  args: string[]
  cwd: string
  /**
   * Work location. If missing, the command runs locally in cwd.
   * Docker/SSH: start via `docker exec`/`ssh`, cwd is the path on the target.
   */
  location?: WorkLocation
  env?: Record<string, string | undefined>
  /** Written to stdin and then closed (e.g. the task). */
  stdin?: string
  /** Leave stdin open; the task comes later via run.send() (prewarmed process, local only). */
  deferStdin?: boolean
  /**
   * Leave stdin open after the task (stdin or send()): further lines via writeInput(), close via endInput().
   * For CLIs with an input stream (Claude Code `--input-format stream-json`). Also at remote locations (after the preamble).
   */
  keepStdinOpen?: boolean
  /** Translates a JSON line into events. May hold state. */
  onJson: (obj: Record<string, any>) => HarnessEvent[]
  /** Non-JSON lines on stdout (optional). */
  onText?: (line: string) => HarnessEvent[]
  /** After process end, before 'exit' (e.g. to clean up or add final events). */
  onClose?: (code: number | null, stderrTail: string, sawResult: boolean) => HarnessEvent[]
  /** For CLIs that catch SIGTERM and then exit with an ordinary code: did this end look like that? */
  looksKilled?: (code: number | null, sawResult: boolean, stderrTail: string) => boolean
  /** Label for error messages. */
  label: string
}

const KILL_SIGNALS = new Set<string>(['SIGTERM', 'SIGINT', 'SIGHUP'])
/** 128 + signal number: how CLIs that clean up first report SIGHUP, SIGINT and SIGTERM. */
const KILL_CODES = new Set([129, 130, 143])
/** Was a process ended by a signal that asks it to quit (another program, a script, the computer shutting down)? */
export const endedBySignal = (code: number | null, signal?: string | null): boolean => (signal ? KILL_SIGNALS.has(signal) : code !== null && KILL_CODES.has(code))

/**
 * Starts a CLI, reads stdout line by line as JSON and returns HarnessEvents.
 * stop(): SIGINT, after 3 s SIGTERM, after another 3 s SIGKILL. At remote locations the signals go via a
 * second connection to the CLI on the target; afterwards the local ssh/docker connection is ended.
 */
/** Run with access to the input stream (only useful with keepStdinOpen). */
export interface JsonlRun extends HarnessRun {
  /** Writes into the open input stream; false if it is closed or the process ended. */
  writeInput(text: string): boolean
  /** Closes the input stream (the CLI processes what it has and exits). */
  endInput(): void
  /** Is the input stream still open? */
  inputOpen(): boolean
}

export function spawnJsonlRun(o: JsonlRunOptions): JsonlRun {
  const q = new AsyncQueue<HarnessEvent>()
  const splitter = new LineSplitter()
  let stderrTail = ''
  let sawResult = false
  let child: ChildProcess
  let exited = false
  /** Leitstand ended the run itself (stop, app quit): the exit code is then not an error. */
  let stopRequested = false
  const exitWaiters: Array<() => void> = []
  // Local without an explicit location – adapters always pass the location (no global location store).
  const loc: WorkLocation = o.location ?? { kind: 'local', cwd: o.cwd }
  if (loc.kind === 'cloud') {
    q.push({ type: 'error', message: tr('{harness}: work location “cloud” is not supported yet.', { harness: o.label }) })
    q.push({ type: 'exit', code: null })
    q.close()
    try {
      o.onClose?.(null, '', false)
    } catch {
      /* doesn't matter */
    }
    return { events: q, stop: async () => {}, writeInput: () => false, endInput: () => {}, inputOpen: () => false }
  }
  const target = targetOf(loc)
  let remote: RemoteRunPlan | null = null

  const emit = (evs: HarnessEvent[]) => {
    for (const e of evs) {
      if (e.type === 'result') sawResult = true
      q.push(e)
    }
  }
  const handleLine = (line: string) => {
    const obj = parseJsonLine(line)
    try {
      if (obj) emit(o.onJson(obj))
      else if (o.onText) emit(o.onText(line))
    } catch (err) {
      emit([{ type: 'error', message: tr('{harness}: output not readable ({error})', { harness: o.label, error: (err as Error).message }) }])
    }
  }
  const finish = (code: number | null, signal: NodeJS.Signals | null = null) => {
    if (exited) return
    exited = true
    if (remote) void remote.cleanup().catch(() => {})
    for (const l of splitter.flush()) handleLine(l)
    if (o.onClose) {
      try {
        emit(o.onClose(code, stderrTail, sawResult))
      } catch {
        /* doesn't matter */
      }
    }
    const killed = !stopRequested && (endedBySignal(code, signal) || !!o.looksKilled?.(code, sawResult, stderrTail))
    if (!sawResult && !stopRequested && !killed && code !== 0 && code !== null) {
      const tail = stderrTail.trim().split('\n').slice(-6).join('\n')
      emit([{ type: 'error', message: tail ? tr('{harness} exited with code {code}:\n{tail}', { harness: o.label, code, tail }) : tr('{harness} exited with code {code}', { harness: o.label, code }) }])
    }
    q.push({ type: 'exit', code, ...(killed ? { killed } : {}) })
    q.close()
    exitWaiters.splice(0).forEach((w) => w())
  }

  try {
    if (target) {
      // Remote: local temp files (e.g. MCP configuration) go along to the target via the boot preamble
      remote = planRemoteRun(target, { cmd: o.cmd, args: o.args, cwd: o.cwd, env: o.env })
      child = spawn(remote.cmd, remote.args, {
        cwd: homedir(),
        env: { ...process.env, PATH: childPathEnv() } as NodeJS.ProcessEnv,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } else {
      const l = launchable(guardHarnessCmd(o.cmd), o.args)
      child = spawn(l.cmd, l.args, {
        cwd: o.cwd,
        env: { ...process.env, PATH: withKillShims(childPathEnv()), ...runLimitsEnv(), ...o.env } as NodeJS.ProcessEnv,
        stdio: [o.stdin !== undefined || o.deferStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: l.windowsVerbatimArguments,
        windowsHide: true
      })
      lowerPriority(child.pid)
    }
  } catch (err) {
    try {
      o.onClose?.(null, '', false) // Clean up (e.g. temp files) even if the start fails
    } catch {
      /* doesn't matter */
    }
    q.push({ type: 'error', message: tr('{harness} could not be started: {error}', { harness: o.label, error: (err as Error).message }) })
    q.push({ type: 'exit', code: null })
    q.close()
    return { events: q, stop: async () => {}, writeInput: () => false, endInput: () => {}, inputOpen: () => false }
  }

  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stdout?.on('data', (d: string) => splitter.push(d).forEach(handleLine))
  child.stderr?.on('data', (d: string) => {
    stderrTail = (stderrTail + d).slice(-4000)
  })
  child.on('error', (err) => {
    const missing = (err as NodeJS.ErrnoException).code === 'ENOENT'
    const msg = missing
      ? remote
        ? tr('{harness}: {tool} not found', { harness: o.label, tool: loc.kind === 'ssh' ? 'ssh' : 'docker' })
        : missingFolderText(o.cwd) ?? tr('{harness} is not installed ({command} not found)', { harness: o.label, command: o.cmd })
      : `${o.label}: ${err.message}`
    emit([{ type: 'error', message: msg }])
    sawResult = true // no second error message about the exit code
    finish(null)
  })
  child.on('close', (code, signal) => finish(code ?? (signal ? null : 0), signal))
  if (remote && child.stdin) {
    child.stdin.on('error', () => {})
    child.stdin.write(remote.preamble)
    if (o.keepStdinOpen) child.stdin.write(o.stdin ?? '')
    else child.stdin.end(o.stdin ?? '')
  } else if (o.stdin !== undefined && child.stdin) {
    child.stdin.on('error', () => {})
    if (o.keepStdinOpen) child.stdin.write(o.stdin)
    else child.stdin.end(o.stdin)
  } else if (o.deferStdin && child.stdin) {
    child.stdin.on('error', () => {})
  }
  const inputOpen = () => !exited && !!child.stdin && !child.stdin.writableEnded && !child.stdin.destroyed

  const waitExit = (ms: number) =>
    new Promise<boolean>((resolve) => {
      if (exited) return resolve(true)
      const t = setTimeout(() => resolve(false), ms)
      exitWaiters.push(() => {
        clearTimeout(t)
        resolve(true)
      })
    })

  return {
    events: q,
    pid: child.pid,
    writeInput(text: string) {
      if (!o.keepStdinOpen || !inputOpen()) return false
      child.stdin!.write(text)
      return true
    },
    endInput() {
      if (inputOpen()) child.stdin!.end()
    },
    inputOpen: () => !!o.keepStdinOpen && inputOpen(),
    ...(o.deferStdin && !remote
      ? {
          send(text: string) {
            if (!inputOpen()) return
            // With an open input stream, stdin stays open for follow-up messages, otherwise the task is the only input
            if (o.keepStdinOpen) child.stdin!.write(text)
            else child.stdin!.end(text)
          },
          alive: () => !exited
        }
      : {}),
    async stop() {
      if (exited) return
      stopRequested = true
      if (remote) {
        // First end the CLI on the target, then the connection
        await remote.signal('INT')
        if (await waitExit(3000)) return
        await remote.signal('TERM')
        if (await waitExit(3000)) return
        await remote.signal('KILL')
        child.kill('SIGTERM')
        if (await waitExit(3000)) return
        child.kill('SIGKILL')
        await waitExit(2000)
        return
      }
      child.kill('SIGINT')
      if (await waitExit(3000)) return
      child.kill('SIGTERM')
      if (await waitExit(3000)) return
      child.kill('SIGKILL')
      await waitExit(2000)
    }
  }
}

/** Combine context and task for CLIs without their own system prompt option. */
export function promptWithContext(prompt: string, systemContext: string, isResume: boolean): string {
  if (isResume || !systemContext.trim()) return prompt
  return `<leitstand-context>\n${systemContext.trim()}\n</leitstand-context>\n\n${prompt}`
}
