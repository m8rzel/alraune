// Gemeinsame Bausteine der Adapter: Zeilen-Puffer, Event-Warteschlange, Prozessstart mit JSONL-Ausgabe,
// Suche nach CLI-Binärdateien und kurze Zusammenfassungen von Werkzeug-Aufrufen.
// Keine Electron-Abhängigkeit (wird in Tests geladen).
import { type ChildProcess, execFile, spawn } from 'node:child_process'
import { accessSync, constants, readFileSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, sep } from 'node:path'
import { planRemoteRun, type RemoteRunPlan, targetOf } from '../locations/remote'
import type { HarnessEvent, HarnessRun, ToolImage, WorkLocation } from './types'
import { PRODUCT_NAME } from '@shared/brand'
import { t as tr } from '@shared/i18n'
import { ownTool } from '@shared/tool-labels'

/** Zerlegt einen Byte-/Text-Strom in vollständige Zeilen; unvollständige Reste bleiben bis zum nächsten Stück liegen. */
export class LineSplitter {
  private rest = ''
  push(chunk: string): string[] {
    const text = this.rest + chunk
    const parts = text.split(/\r?\n/)
    this.rest = parts.pop() ?? ''
    return parts.filter((l) => l.trim().length > 0)
  }
  /** Am Ende: verbliebene (evtl. unvollständige) Zeile. */
  flush(): string[] {
    const r = this.rest
    this.rest = ''
    return r.trim() ? [r] : []
  }
}

/** JSON einer Zeile lesen, ohne zu werfen. */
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

/** Einfache asynchrone Warteschlange als AsyncIterable. */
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

/** Ordner, in denen CLIs typischerweise liegen. Aus dem Finder gestartete Apps haben nur einen kargen PATH. */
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
    // Windows: npm-Shims (%APPDATA%\npm), Nutzer-Installationen (Claude-Installer: %USERPROFILE%\.local\bin)
    const appData = process.env.APPDATA ?? join(home, 'AppData', 'Roaming')
    const local = process.env.LOCALAPPDATA ?? join(home, 'AppData', 'Local')
    const win = [join(home, '.local', 'bin'), join(appData, 'npm'), join(home, '.bun', 'bin'), join(home, '.opencode', 'bin'), join(home, '.grok', 'bin'), join(local, 'Volta', 'bin'), join(local, 'pnpm')]
    return [...new Set([...fromEnv, ...win])]
  }
  return [...new Set([...fromEnv, ...extra])]
}

/** Endungen, unter denen Windows ein Programm findet (.exe vor npm-Shims .cmd); sonst nur der Name selbst. */
export function binaryNames(name: string, platform: NodeJS.Platform = process.platform): string[] {
  if (platform !== 'win32' || /\.(exe|cmd|bat|com)$/i.test(name)) return [name]
  return ['.exe', '.cmd', '.bat', '.com'].map((e) => name + e)
}

/** Ziel-Skript eines npm-Shims (cmd-shim: "%_prog%" "%dp0%\node_modules\…\cli.js" %*), sonst null. */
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

/** Ein Argument für cmd.exe /s /c in Anführungszeichen setzen. */
function cmdQuote(a: string): string {
  return `"${a.replace(/"/g, '""')}"`
}

/**
 * Startbarer Befehl. Windows startet .cmd/.bat (npm-Shims wie codex.cmd, gemini.cmd) nicht ohne Shell (Node: EINVAL).
 * Ein npm-Shim läuft daher direkt mit node (sauberer Prozessbaum, kein Quoting über cmd.exe); ohne node über cmd.exe.
 * Auf macOS und Linux unverändert.
 */
export function launchable(cmd: string, args: string[], platform: NodeJS.Platform = process.platform): { cmd: string; args: string[]; windowsVerbatimArguments?: boolean } {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(cmd)) return { cmd, args }
  const script = npmShimTarget(cmd)
  const node = script ? findBinary('node') : null
  if (script && node) return { cmd: node, args: [script, ...args] }
  return { cmd: process.env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', `"${[cmd, ...args].map(cmdQuote).join(' ')}"`], windowsVerbatimArguments: true }
}

/** PATH-Wert für Kindprozesse (damit z. B. node/git/npx gefunden werden). */
export function childPathEnv(): string {
  return searchPath().join(delimiter)
}

/** Selbst gewählte Pfade je Programmname (z. B. claude → /opt/…/claude), gesetzt aus den Einstellungen. */
const binaryOverrides = new Map<string, string>()

/** Eigenen Pfad für ein Programm setzen (null = wieder im PATH suchen). */
export function setBinaryOverride(name: string, path: string | null): void {
  if (path) binaryOverrides.set(name, path)
  else binaryOverrides.delete(name)
}

/** Programmnamen echter Harness-CLIs (siehe harness/binaries.ts BINARY_NAMES) */
const HARNESS_BINARIES = new Set(['claude', 'codex', 'gemini', 'opencode', 'grok'])

/**
 * Sperre für Test-Instanzen (LEITSTAND_TEST=1): Harness-CLIs nur aus LEITSTAND_FAKE_HARNESS_DIR (Ersatz-Harness),
 * nie aus PATH oder einem gespeicherten Pfad. Echte Läufe nur mit ausdrücklicher Freischaltung
 * LEITSTAND_ALLOW_REAL_HARNESS=1. Liefert undefined, wenn die Sperre nicht greift.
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

/** Befehl vor dem Start prüfen: in Test-Instanzen nie eine echte Harness-CLI (auch nicht über den Fallback „claude“ aus PATH) */
export function guardHarnessCmd(cmd: string, env: NodeJS.ProcessEnv = process.env): string {
  const t = testHarnessBinary(basename(cmd), env)
  if (t === undefined || isTempFake(cmd)) return cmd
  if (t === null) throw new Error(`Test instance: real harness blocked (${basename(cmd)}); fake harness via LEITSTAND_FAKE_HARNESS_DIR`)
  return t
}

const TEMP_ROOTS = ['/private/var/folders', '/private/tmp', '/tmp', '/var/folders']

/** Von Tests selbst angelegte Ersatz-CLI im Temp-Ordner (echte CLIs liegen nie dort): auch im Testmodus erlaubt */
function isTempFake(p: string): boolean {
  if (!isAbsolute(p)) return false
  try {
    const real = realpathSync(p)
    // Feste Temp-Wurzeln (nicht $TMPDIR, das auf $HOME o. ä. zeigen könnte)
    return TEMP_ROOTS.some((r) => real.startsWith(r + sep))
  } catch {
    return false
  }
}

/** Sucht eine ausführbare Datei: zuerst ein selbst gewählter Pfad, dann der erweiterte PATH. */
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
      /* gewählter Pfad nicht (mehr) ausführbar – normale Suche */
    }
  }
  for (const dir of searchPath()) {
    for (const n of binaryNames(name)) {
      const p = join(dir, n)
      try {
        accessSync(p, constants.X_OK)
        return p
      } catch {
        /* weiter */
      }
    }
  }
  return null
}

/** Führt einen kurzen Befehl aus und liefert stdout (oder null bei Fehler/Timeout). Nur für Erkennung. */
export function runQuiet(cmd: string, args: string[], timeoutMs = 8000): Promise<{ stdout: string; stderr: string; code: number } | null> {
  return new Promise((resolve) => {
    const l = launchable(cmd, args)
    execFile(l.cmd, l.args, { timeout: timeoutMs, env: { ...process.env, PATH: childPathEnv() }, maxBuffer: 1024 * 1024, windowsVerbatimArguments: l.windowsVerbatimArguments, windowsHide: true }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null)
      if (err && err.killed) return resolve(null)
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
      resolve({ stdout: String(stdout), stderr: String(stderr), code })
    })
  })
}

/** Erste Versionsnummer aus einer Ausgabe ziehen. */
export function extractVersion(s: string): string | null {
  const m = s.match(/\d+\.\d+(?:\.\d+)?(?:[-+][\w.]+)?/)
  return m ? m[0] : null
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s)

/** Menschenlesbare Kurzbeschreibung eines Werkzeug-Aufrufs (für Statuszeile und kompakte Nachricht). */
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

/**
 * Kurzer, lesbarer Statustext für die Thread-Karte (statt des rohen Befehls samt Heredoc): die Beschreibung, die die
 * Harness mitschickt (Claude: description), sonst „Führt ein Python-Skript aus“ bzw. die erste Zeile des Befehls.
 * Der vollständige Befehl bleibt im Verlauf (summarizeToolUse).
 */
export function readableToolStep(name: string, input: unknown): string {
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const n = name.toLowerCase()
  if (!(n === 'bash' || n === 'shell' || n === 'run_shell_command' || n === 'command_execution')) return summarizeToolUse(name, input)
  const desc = typeof i.description === 'string' ? i.description.trim() : ''
  if (desc) return clip(desc.replace(/\s+/g, ' '), 120)
  let cmd = (Array.isArray(i.command) ? i.command.join(' ') : String(i.command ?? i.cmd ?? '')).trim()
  // Shell-Hülle der Harness (Codex: /bin/zsh -lc "…") abschneiden, damit das eigentliche Programm zählt
  const wrap = cmd.match(/^(?:\S*\/)?(?:ba|z)?sh\s+-l?c\s+(['"])([\s\S]*)\1$/)
  if (wrap) cmd = wrap[2].trim()
  const first = cmd.split('\n')[0].trim()
  const prog = (first.replace(/^(\w+=\S*\s+)*/, '').split(/\s+/)[0] ?? '').split('/').pop() ?? ''
  const inline = cmd.includes('\n') || /\s-[ce]\s/.test(first) || /<<-?\s*['"]?\w/.test(first)
  const label = INTERPRETER_LABELS.find(([re]) => re.test(prog))?.[1]
  if (label && inline) return tr(label)
  return clip(tr('Runs “{command}”', { command: first.replace(/\s*<<-?\s*['"]?\w+['"]?.*$/, '').replace(/\s+/g, ' ') }), 120)
}

/** Werkzeuge, die Dateien ändern → Pfad, sonst null. */
export function changedFileOf(name: string, input: unknown): string | null {
  const n = name.toLowerCase()
  if (!['write', 'edit', 'multiedit', 'notebookedit', 'write_file', 'replace', 'edit_file'].includes(n)) return null
  const i = (input && typeof input === 'object' ? input : {}) as Record<string, any>
  const p = i.file_path ?? i.path ?? i.filePath ?? i.notebook_path
  return typeof p === 'string' ? p : null
}

/** Werkzeug-Ausgabe zu Text machen (String, Array aus Text-Blöcken oder Objekt). */
export function toolOutputText(content: unknown): string {
  if (content == null) return ''
  if (typeof content === 'string') return content
  if (Array.isArray(content))
    return content
      .map((c) => (typeof c === 'string' ? c : c && typeof c === 'object' && 'text' in c ? String((c as any).text) : c?.type === 'image' ? '[Bild]' : ''))
      .filter(Boolean)
      .join('\n')
  // MCP-Ergebnis {content:[…]}: wie ein Block-Array
  if (typeof content === 'object' && Array.isArray((content as any).content)) return toolOutputText((content as any).content)
  try {
    // Bildblöcke nie als Base64 in den Text (der landet in der DB-Nachricht)
    return JSON.stringify(content, (_k, v) => (v && typeof v === 'object' && v.type === 'image' ? '[Bild]' : v))
  } catch {
    return String(content)
  }
}

/** Höchstens so viele Bilder je Werkzeug-Ergebnis werden übernommen */
export const TOOL_IMAGES_MAX = 8

/** data:image/…;base64,… → ToolImage (sonst null) */
export function imageFromDataUrl(url: unknown): ToolImage | null {
  if (typeof url !== 'string') return null
  const m = /^data:(image\/[a-z0-9.+-]+);base64,/i.exec(url.slice(0, 100))
  return m ? { mediaType: m[1].toLowerCase(), data: url.slice(m[0].length) } : null
}

/** Ein Block als Bild: Claude-Format {type:'image', source:{type:'base64', media_type, data}} oder MCP-Format {type:'image', data, mimeType} */
function imageOfBlock(c: any): ToolImage | null {
  if (!c || typeof c !== 'object' || c.type !== 'image') return null
  const src = c.source
  if (src && typeof src === 'object' && src.type === 'base64' && typeof src.data === 'string')
    return { mediaType: String(src.media_type ?? src.mediaType ?? ''), data: src.data }
  if (typeof c.data === 'string') return { mediaType: String(c.mimeType ?? c.mime_type ?? c.mediaType ?? ''), data: c.data }
  return null
}

/**
 * Bilder aus einer Werkzeug-Ausgabe (Array aus Blöcken, auch verschachtelt in content oder als {content:[…]} wie bei
 * MCP-Ergebnissen). Nur Base64-Blöcke; URLs werden nicht geholt.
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

/** images nur anhängen, wenn es welche gibt (Events ohne Bild bleiben unverändert) */
export function withImages<T extends object>(ev: T, images: ToolImage[]): T & { images?: ToolImage[] } {
  return images.length ? { ...ev, images } : ev
}

export interface JsonlRunOptions {
  cmd: string
  args: string[]
  cwd: string
  /**
   * Arbeitsort. Fehlt er, läuft der Befehl lokal im cwd.
   * Docker/SSH: Start über `docker exec`/`ssh`, cwd ist der Pfad am Ziel.
   */
  location?: WorkLocation
  env?: Record<string, string | undefined>
  /** Wird an stdin geschrieben und dann geschlossen (z. B. der Auftrag). */
  stdin?: string
  /** stdin offen lassen; der Auftrag kommt später über run.send() (vorgewärmter Prozess, nur lokal). */
  deferStdin?: boolean
  /**
   * stdin nach dem Auftrag (stdin bzw. send()) offen lassen: weitere Zeilen über writeInput(), Schluss über endInput().
   * Für CLIs mit Eingabestrom (Claude Code `--input-format stream-json`). Auch an entfernten Orten (nach der Präambel).
   */
  keepStdinOpen?: boolean
  /** Übersetzt eine JSON-Zeile in Events. Darf Zustand halten. */
  onJson: (obj: Record<string, any>) => HarnessEvent[]
  /** Nicht-JSON-Zeilen auf stdout (optional). */
  onText?: (line: string) => HarnessEvent[]
  /** Nach Prozessende, vor 'exit' (z. B. um aufzuräumen oder letzte Events zu ergänzen). */
  onClose?: (code: number | null, stderrTail: string, sawResult: boolean) => HarnessEvent[]
  /** Etikett für Fehlermeldungen. */
  label: string
}

/**
 * Startet eine CLI, liest stdout zeilenweise als JSON und liefert HarnessEvents.
 * stop(): SIGINT, nach 3 s SIGTERM, nach weiteren 3 s SIGKILL. An entfernten Orten gehen die Signale über eine
 * zweite Verbindung an die CLI am Ziel; danach wird die lokale ssh/docker-Verbindung beendet.
 */
/** Lauf mit Zugriff auf den Eingabestrom (nur sinnvoll mit keepStdinOpen). */
export interface JsonlRun extends HarnessRun {
  /** Schreibt in den offenen Eingabestrom; false, wenn er zu ist oder der Prozess endete. */
  writeInput(text: string): boolean
  /** Schließt den Eingabestrom (die CLI arbeitet ab, was sie hat, und endet). */
  endInput(): void
  /** Ist der Eingabestrom noch offen? */
  inputOpen(): boolean
}

export function spawnJsonlRun(o: JsonlRunOptions): JsonlRun {
  const q = new AsyncQueue<HarnessEvent>()
  const splitter = new LineSplitter()
  let stderrTail = ''
  let sawResult = false
  let child: ChildProcess
  let exited = false
  /** Leitstand hat den Lauf selbst beendet (Stopp, App-Ende): der Exit-Code ist dann kein Fehler. */
  let stopRequested = false
  const exitWaiters: Array<() => void> = []
  // Ohne ausdrücklichen Ort lokal – Adapter geben den Ort immer mit (kein globaler Ortsspeicher).
  const loc: WorkLocation = o.location ?? { kind: 'local', cwd: o.cwd }
  if (loc.kind === 'cloud') {
    q.push({ type: 'error', message: tr('{harness}: work location “cloud” is not supported yet.', { harness: o.label }) })
    q.push({ type: 'exit', code: null })
    q.close()
    try {
      o.onClose?.(null, '', false)
    } catch {
      /* egal */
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
  const finish = (code: number | null) => {
    if (exited) return
    exited = true
    if (remote) void remote.cleanup().catch(() => {})
    for (const l of splitter.flush()) handleLine(l)
    if (o.onClose) {
      try {
        emit(o.onClose(code, stderrTail, sawResult))
      } catch {
        /* egal */
      }
    }
    if (!sawResult && !stopRequested && code !== 0 && code !== null) {
      const tail = stderrTail.trim().split('\n').slice(-6).join('\n')
      emit([{ type: 'error', message: tail ? tr('{harness} exited with code {code}:\n{tail}', { harness: o.label, code, tail }) : tr('{harness} exited with code {code}', { harness: o.label, code }) }])
    }
    q.push({ type: 'exit', code })
    q.close()
    exitWaiters.splice(0).forEach((w) => w())
  }

  try {
    if (target) {
      // Entfernt: lokale Temp-Dateien (z. B. MCP-Konfiguration) gehen über die Boot-Präambel mit ans Ziel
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
        env: { ...process.env, PATH: childPathEnv(), ...o.env } as NodeJS.ProcessEnv,
        stdio: [o.stdin !== undefined || o.deferStdin ? 'pipe' : 'ignore', 'pipe', 'pipe'],
        windowsVerbatimArguments: l.windowsVerbatimArguments,
        windowsHide: true
      })
    }
  } catch (err) {
    try {
      o.onClose?.(null, '', false) // Aufräumen (z. B. Temp-Dateien) auch wenn der Start scheitert
    } catch {
      /* egal */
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
        : tr('{harness} is not installed ({command} not found)', { harness: o.label, command: o.cmd })
      : `${o.label}: ${err.message}`
    emit([{ type: 'error', message: msg }])
    sawResult = true // keine zweite Fehlermeldung über den Exit-Code
    finish(null)
  })
  child.on('close', (code, signal) => finish(code ?? (signal ? null : 0)))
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
            // Mit offenem Eingabestrom bleibt stdin für Folge-Nachrichten offen, sonst ist der Auftrag die einzige Eingabe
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
        // Erst die CLI am Ziel beenden, dann die Verbindung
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

/** Kontext und Auftrag für CLIs ohne eigene System-Prompt-Option zusammenfügen. */
export function promptWithContext(prompt: string, systemContext: string, isResume: boolean): string {
  if (isResume || !systemContext.trim()) return prompt
  return `<leitstand-context>\n${systemContext.trim()}\n</leitstand-context>\n\n${prompt}`
}
