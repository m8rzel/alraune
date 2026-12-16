// Ausführung der App-Steuerung: Swift-Helfer (je App-Start beim ersten Gebrauch mit swiftc kompiliert, Hash-geprüft).
// Fehlt swiftc, gehen „Apps auflisten“ und „App nach vorn holen“ über osascript/JXA (NSWorkspace, keine Apple Events);
// Bedienbaum, Klicken und Tippen brauchen dann den Helfer und melden das klar.
// Tests ersetzen die Ausführung mit setAxBackend().
import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { childPathEnv, findBinary } from '../harness/util'
import { AX_SWIFT_SOURCE } from './ax-swift'

export type AxOp = 'trusted' | 'list' | 'focus' | 'tree' | 'press' | 'type'

export interface AxRequest {
  op: AxOp
  pid?: number
  path?: string
  text?: string
  submit?: boolean
  maxDepth?: number
  maxNodes?: number
}

/** Antwort des Helfers; bei Fehlern { error, message }. */
export type AxResponse = Record<string, unknown> & { error?: string; message?: string }

export type AxBackend = (req: AxRequest, timeoutMs: number) => Promise<AxResponse>

export class AxBackendError extends Error {}

let override: AxBackend | null = null

/** Nur für Tests: Ausführung ersetzen (null = wieder echt). */
export function setAxBackend(fn: AxBackend | null): void {
  override = fn
}

export function runAx(req: AxRequest, timeoutMs = 20_000): Promise<AxResponse> {
  return (override ?? realBackend)(req, timeoutMs)
}

// ---------- Swift-Helfer ----------
// Härtung: Der Helfer wird je App-Start beim ersten Gebrauch NEU kompiliert, in einen eigenen Ordner (0700) außerhalb
// des Datenordners; die Binärdatei bekommt 0500. Ihr SHA-256 liegt im Speicher und in einer Datei daneben. Vor jedem
// Start wird der Hash geprüft; weicht er ab (oder fehlt der Hash im Speicher), wird gelöscht und neu kompiliert.
// Einem schon vorher auf der Platte liegenden Kompilat wird nie vertraut.

/** Übersetzt Quelltext → Binärdatei. Standard: swiftc. Tests ersetzen ihn (setHelperCompilerForTests). */
export type HelperCompiler = (srcPath: string, outPath: string) => Promise<void>

interface Helper {
  dir: string
  bin: string
  sha256: string
}

let helper: Helper | null = null
let compiling: Promise<Helper | null> | null = null
let compilerOverride: HelperCompiler | null = null

/** Nur für Tests: Compiler ersetzen bzw. Zustand zurücksetzen. */
export function setHelperCompilerForTests(fn: HelperCompiler | null): void {
  compilerOverride = fn
  helper = null
  compiling = null
}

export function currentHelperForTests(): Helper | null {
  return helper
}

function swiftcCompiler(): HelperCompiler | null {
  const swiftc = findBinary('swiftc') ?? (existsSync('/usr/bin/swiftc') ? '/usr/bin/swiftc' : null)
  if (process.platform !== 'darwin' || !swiftc) return null
  return (src, out) =>
    new Promise((resolve, reject) => {
      execFile(swiftc, ['-O', '-o', out, src], { timeout: 180_000, env: { ...process.env, PATH: childPathEnv() } }, (err, _o, stderr) => {
        if (err) reject(new Error(String(stderr).split('\n').slice(0, 6).join('\n') || err.message))
        else resolve()
      })
    })
}

function sha256File(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function discard(h: Helper | null): void {
  if (!h) return
  try {
    rmSync(h.dir, { recursive: true, force: true })
  } catch {
    /* egal */
  }
}

/** Kompiliert den Helfer neu in einen frischen 0700-Ordner. null = kein Compiler oder Fehler. */
async function build(): Promise<Helper | null> {
  const compile = compilerOverride ?? swiftcCompiler()
  if (!compile) return null
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-ax-'))
  chmodSync(dir, 0o700)
  const src = join(dir, 'main.swift')
  const bin = join(dir, 'leitstand-ax')
  writeFileSync(src, AX_SWIFT_SOURCE, { mode: 0o600 })
  try {
    await compile(src, bin)
    chmodSync(bin, 0o500)
    const sha256 = sha256File(bin)
    writeFileSync(`${bin}.sha256`, sha256, { mode: 0o400 })
    return { dir, bin, sha256 }
  } catch (err) {
    console.error('[ax] Swift-Helfer ließ sich nicht kompilieren:', (err as Error).message)
    discard({ dir, bin, sha256: '' })
    return null
  }
}

/** Unverändert? Hash der Datei = Hash im Speicher = Hash in der Datei daneben, Rechte 0500. */
function verify(h: Helper): boolean {
  try {
    const st = statSync(h.bin)
    if ((st.mode & 0o777) !== 0o500 || (statSync(h.dir).mode & 0o777) !== 0o700) return false
    return sha256File(h.bin) === h.sha256 && readFileSync(`${h.bin}.sha256`, 'utf8').trim() === h.sha256
  } catch {
    return false
  }
}

/** Liefert einen geprüften Helfer; baut neu, wenn keiner im Speicher ist oder die Prüfung fehlschlägt. */
export async function ensureHelper(): Promise<string | null> {
  if (helper && verify(helper)) return helper.bin
  if (helper) {
    console.error('[ax] Swift-Helfer wurde verändert – wird gelöscht und neu kompiliert.')
    discard(helper)
    helper = null
  }
  if (!compiling)
    compiling = build().finally(() => {
      compiling = null
    })
  helper = await compiling
  return helper && verify(helper) ? helper.bin : null
}

function runProcess(cmd: string, args: string[], stdin: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PATH: childPathEnv() } })
    let out = ''
    let err = ''
    const t = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new AxBackendError('Zeitüberschreitung bei der App-Steuerung'))
    }, timeoutMs)
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      out += d
      if (out.length > 8 * 1024 * 1024) child.kill('SIGKILL')
    })
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)))
    child.on('error', (e) => {
      clearTimeout(t)
      reject(e)
    })
    child.on('close', (code) => {
      clearTimeout(t)
      if (out.trim()) resolve(out)
      else reject(new AxBackendError(`App-Steuerung beendet mit Code ${code}${err.trim() ? `: ${err.trim().split('\n').pop()}` : ''}`))
    })
    child.stdin.on('error', () => {})
    child.stdin.end(stdin)
  })
}

// ---------- JXA-Rückfallweg (nur Liste und Fokus) ----------

/** JXA über die ObjC-Brücke (NSWorkspace): keine Apple Events, also keine Automations-Nachfrage. */
export const JXA_FALLBACK = `
ObjC.import('AppKit');
function run(argv) {
  var req = JSON.parse(argv[0]);
  var apps = $.NSWorkspace.sharedWorkspace.runningApplications;
  if (req.op === 'list') {
    var out = [];
    for (var i = 0; i < apps.count; i++) {
      var a = apps.objectAtIndex(i);
      if (a.activationPolicy != 0) continue;
      out.push({ name: ObjC.unwrap(a.localizedName) || '?', bundleId: ObjC.unwrap(a.bundleIdentifier) || null, pid: a.processIdentifier, active: !!a.active, hidden: !!a.hidden });
    }
    return JSON.stringify({ apps: out });
  }
  if (req.op === 'focus') {
    var app = $.NSRunningApplication.runningApplicationWithProcessIdentifier(req.pid);
    if (!app || app.isNil()) return JSON.stringify({ error: 'no_app', message: 'App läuft nicht (mehr)' });
    if (app.hidden) app.unhide;
    return JSON.stringify({ ok: !!app.activateWithOptions(1) });
  }
  return JSON.stringify({ error: 'no_helper', message: 'nicht im Rückfallweg' });
}
`

const realBackend: AxBackend = async (req, timeoutMs) => {
  if (process.platform !== 'darwin') return { error: 'unsupported', message: 'App-Steuerung gibt es nur auf macOS.' }
  const bin = await ensureHelper()
  let raw: string
  if (bin) raw = await runProcess(bin, [], JSON.stringify(req), timeoutMs)
  else if (req.op === 'list' || req.op === 'focus') raw = await runProcess('/usr/bin/osascript', ['-l', 'JavaScript', '-e', JXA_FALLBACK, JSON.stringify(req)], '', timeoutMs)
  else
    return {
      error: 'no_helper',
      message: 'Bedienbaum, Klicken und Tippen brauchen den kleinen Swift-Helfer, und swiftc (Xcode-Befehlszeilenwerkzeuge) fehlt auf diesem Mac.'
    }
  try {
    return JSON.parse(raw) as AxResponse
  } catch {
    throw new AxBackendError('Antwort der App-Steuerung nicht lesbar')
  }
}
