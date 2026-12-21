// Ausführung an entfernten Arbeitsorten: Docker-Container auf diesem Mac (`docker exec`) und andere Rechner per SSH.
// Keine Electron-Abhängigkeit (wird in Tests geladen).
//
// Ablauf eines Laufs: Lokal startet `ssh -T <host> …` bzw. `docker exec -i <container> sh -c …`. Das kurze
// Startskript liest die ersten N Bytes von stdin als Boot-Skript (Umgebungsvariablen, Hilfsdateien wie die
// MCP-Konfiguration, cd in den Arbeitsordner) und ersetzt sich dann per `exec` durch die CLI. Der Rest von stdin
// (der Auftrag) geht direkt an die CLI. So stehen Tokens weder in der lokalen noch in der entfernten Prozessliste.
// Abbruch: über eine zweite Verbindung `kill -INT <pid>` am Ziel (die PID schreibt das Boot-Skript in den Laufordner).
import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, sep } from 'node:path'
import { childPathEnv, findBinary, testHarnessBinary } from '../harness/util'
import type { WorkLocation } from '../harness/types'
import { t as tr } from '@shared/i18n'

export type RemoteKind = 'ssh' | 'docker'
export interface RemoteTarget {
  kind: RemoteKind
  /** ssh: Host, docker: Container-Name */
  host: string
}

/** POSIX-Quoting in einfachen Anführungszeichen. */
export function shq(s: string): string {
  if (s === '') return "''"
  if (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s)) return s
  return `'${s.replace(/'/g, `'\\''`)}'`
}

/** Typische CLI-Ordner am Ziel; nicht-interaktive SSH-Sitzungen haben nur /usr/bin:/bin. */
export const REMOTE_PATH_EXPORT =
  'PATH="$HOME/.local/bin:$HOME/.claude/local:$HOME/.npm-global/bin:$HOME/.bun/bin:$HOME/.opencode/bin:$HOME/.grok/bin:$HOME/.volta/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"; export PATH'

/**
 * Docker: read-only eingehängte Login-Dateien (siehe loginMountCandidates in docker.ts) für die CLIs sichtbar machen.
 * Nur Verweise (Symlinks) in einem beschreibbaren Ordner im Container – die Datei selbst bleibt read-only und wird nie kopiert.
 * Vom Adapter gesetzte Variablen (adapterEnv, z. B. CODEX_HOME) haben Vorrang; ein vom Image gesetztes CODEX_HOME wird
 * ersetzt (der Nutzer hat den Login-Haken gesetzt), dessen config.toml wird mitverlinkt. Fehlt /leitstand-logins, passiert nichts.
 */
export function dockerLoginLinks(adapterEnv: Iterable<string> = []): string {
  const set = new Set(adapterEnv)
  const lines = ['L=/leitstand-logins; h="${HOME:-/tmp}/.leitstand-logins"']
  if (!set.has('CODEX_HOME'))
    lines.push(
      'if [ -r "$L/codex/auth.json" ]; then o="${CODEX_HOME:-}"; mkdir -p "$h/codex" && ln -sf "$L/codex/auth.json" "$h/codex/auth.json" && { [ -z "$o" ] || [ ! -f "$o/config.toml" ] || ln -sf "$o/config.toml" "$h/codex/config.toml"; } && CODEX_HOME="$h/codex" && export CODEX_HOME; fi'
    )
  if (!set.has('CLAUDE_CONFIG_DIR'))
    lines.push(
      'if [ -r "$L/claude/.credentials.json" ]; then mkdir -p "$h/claude" && ln -sf "$L/claude/.credentials.json" "$h/claude/.credentials.json" && CLAUDE_CONFIG_DIR="$h/claude" && export CLAUDE_CONFIG_DIR; fi'
    )
  if (!set.has('XDG_DATA_HOME'))
    lines.push(
      'if [ -r "$L/opencode/auth.json" ]; then mkdir -p "$h/xdg/opencode" && ln -sf "$L/opencode/auth.json" "$h/xdg/opencode/auth.json" && XDG_DATA_HOME="$h/xdg" && export XDG_DATA_HOME; fi'
    )
  lines.push(
    'if [ -r "$L/gemini/oauth_creds.json" ] && [ ! -e "${HOME:-/tmp}/.gemini/oauth_creds.json" ]; then mkdir -p "${HOME:-/tmp}/.gemini" && ln -s "$L/gemini/oauth_creds.json" "${HOME:-/tmp}/.gemini/oauth_creds.json"; fi'
  )
  return lines.join('\n')
}

/** Standardfall ohne Adapter-Variablen (für Tests und Diagnose). */
export const DOCKER_LOGIN_LINKS = dockerLoginLinks()

/** CLIs, nach denen am Ziel gesucht wird. */
export const REMOTE_CLIS = ['claude', 'codex', 'gemini', 'opencode', 'grok'] as const

export const SSH_BASE_OPTS = ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=4']

export function sshBin(): string {
  return findBinary('ssh') ?? '/usr/bin/ssh'
}
export function dockerBin(): string {
  return findBinary('docker') ?? 'docker'
}

/** Befehl, der ein POSIX-Shellskript am Ziel ausführt (stdin wird durchgereicht). */
export function scriptCommand(t: RemoteTarget, script: string, extraSshOpts: string[] = []): { cmd: string; args: string[] } {
  if (t.kind === 'ssh') return { cmd: sshBin(), args: ['-T', ...SSH_BASE_OPTS, ...extraSshOpts, t.host, `exec /bin/sh -c ${shq(script)}`] }
  return { cmd: dockerBin(), args: ['exec', '-i', t.host, 'sh', '-c', script] }
}

export interface ScriptResult {
  code: number
  stdout: string
  stderr: string
}

/** Führt ein kurzes Skript am Ziel aus. null = Befehl (ssh/docker) fehlt oder Zeitlimit. */
export function runRemoteScript(t: RemoteTarget, script: string, opts: { timeoutMs?: number; stdin?: string; sshOpts?: string[]; maxBuffer?: number } = {}): Promise<ScriptResult | null> {
  const { cmd, args } = scriptCommand(t, script, opts.sshOpts)
  return new Promise((resolve) => {
    const child = execFile(
      cmd,
      args,
      { timeout: opts.timeoutMs ?? 20000, env: { ...process.env, PATH: childPathEnv() }, maxBuffer: opts.maxBuffer ?? 4 * 1024 * 1024 },
      (err, stdout, stderr) => {
        if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null)
        if (err && err.killed) return resolve(null)
        const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
        resolve({ code, stdout: String(stdout), stderr: String(stderr) })
      }
    )
    child.stdin?.on('error', () => {})
    child.stdin?.end(opts.stdin ?? '')
  })
}

/** Ziel aus einem WorkLocation (nur ssh/docker). */
export function targetOf(loc: WorkLocation): RemoteTarget | null {
  if ((loc.kind === 'ssh' || loc.kind === 'docker') && loc.host) return { kind: loc.kind, host: loc.host }
  return null
}

// ---------------------------------------------------------------------------------------------
// Lauf einer CLI am Ziel

export interface RemoteRunRequest {
  /** Lokaler Pfad oder Name der CLI; am Ziel wird nur der Name über PATH gesucht. */
  cmd: string
  args: string[]
  cwd: string
  /** Nur die vom Adapter gesetzten Variablen (nicht process.env); gehen über das Boot-Skript. */
  env?: Record<string, string | undefined>
  /** Basisordner für Laufdateien am Ziel; Standard LEITSTAND_REMOTE_RUN_BASE, sonst "$TMPDIR" bzw. /tmp. "~/" = Home am Ziel. */
  runBase?: string
}

export interface RemoteRunPlan {
  cmd: string
  args: string[]
  /** Muss vor dem eigentlichen stdin geschrieben werden. */
  preamble: string
  /** Signal an die CLI am Ziel schicken. */
  signal(sig: 'INT' | 'TERM' | 'KILL'): Promise<void>
  /** Laufordner am Ziel entfernen (nach Ende). */
  cleanup(): Promise<void>
  /** Shell-Ausdruck des Laufordners (für Tests/Diagnose). */
  runDirExpr: string
}

const LOCAL_URL_RE = /http:\/\/(?:127\.0\.0\.1|localhost):(\d{2,5})/g

/** Lokale Temp-Dateien der Adapter (MCP-Konfiguration, Einstellungen), die ans Ziel mitgehen müssen. */
function localTempFile(value: string): boolean {
  if (!isAbsolute(value) || !value.includes(`${sep}leitstand-`)) return false
  try {
    if (!existsSync(value) || !statSync(value).isFile() || statSync(value).size > 1024 * 1024) return false
    const tmp = realpathSync(tmpdir())
    return realpathSync(value).startsWith(tmp + sep)
  } catch {
    return false
  }
}

function runDirExpression(id: string, base?: string): string {
  let b: string
  if (!base) b = '"${TMPDIR:-/tmp}"'
  else if (base === '~') b = '"$HOME"'
  else if (base.startsWith('~/')) b = `"$HOME"/${shq(base.slice(2))}`
  else b = shq(base)
  return `${b}/leitstand-run-${id}`
}

/**
 * Plant einen Lauf am Ziel: Befehl für den lokalen Prozess plus Boot-Präambel für stdin.
 * Lokale Adresse des Leitstand-MCP-Servers (127.0.0.1:<port>) wird erreichbar gemacht:
 * ssh per Rückwärts-Tunnel (-R), Docker über host.docker.internal.
 */
export function planRemoteRun(t: RemoteTarget, req: RemoteRunRequest): RemoteRunPlan {
  const id = randomBytes(6).toString('hex')
  const dExpr = runDirExpression(id, req.runBase ?? process.env.LEITSTAND_REMOTE_RUN_BASE)
  const ports = new Set<string>()
  const rewrite = (s: string): string =>
    s.replace(LOCAL_URL_RE, (m, port: string) => {
      ports.add(port)
      return t.kind === 'docker' ? `http://host.docker.internal:${port}` : m
    })

  const files: string[] = []
  const fileRef = (localPath: string): string => {
    const i = files.length
    files.push(`printf '%s' ${shq(rewrite(readFileSync(localPath, 'utf8')))} > "$d/f${i}"`)
    return `"$d/f${i}"`
  }
  const argWords = req.args.map((a) => (localTempFile(a) ? fileRef(a) : shq(rewrite(a))))
  const envLines: string[] = []
  for (const [k, v] of Object.entries(req.env ?? {})) {
    if (v === undefined || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue
    envLines.push(`${k}=${localTempFile(v) ? fileRef(v) : shq(rewrite(v))}; export ${k}`)
  }
  // Test-Instanz: am Ziel nie die echte CLI, nur die Ersatz-Harness per absolutem Pfad (Test-sshd läuft auf diesem Rechner)
  const fake = testHarnessBinary(basename(req.cmd))
  if (fake === null) throw new Error('Test instance: real harness blocked (LEITSTAND_FAKE_HARNESS_DIR missing)')
  const bin = fake ?? basename(req.cmd)
  const boot = [
    REMOTE_PATH_EXPORT,
    ...files,
    ...envLines,
    ...(t.kind === 'docker' ? [dockerLoginLinks(Object.keys(req.env ?? {}))] : []),
    `cd ${shq(req.cwd)} || { echo "${tr('Working folder {path} is missing on the target', { path: req.cwd }).replace(/["$`\\]/g, '')}" >&2; exit 98; }`,
    `command -v ${shq(bin)} >/dev/null 2>&1 || { echo "${tr('{bin} is not installed on the target', { bin }).replace(/["$`\\]/g, '')}" >&2; exit 127; }`,
    'echo $$ > "$d/pid"',
    `exec ${shq(bin)} ${argWords.join(' ')}`,
    ''
  ].join('\n')
  const n = Buffer.byteLength(boot, 'utf8')
  const starter = `umask 077; d=${dExpr}; mkdir -p "$d" || exit 97; dd bs=1 count=${n} of="$d/boot.sh" 2>/dev/null || exit 97; . "$d/boot.sh"`

  const forwards = t.kind === 'ssh' ? [...ports].flatMap((p) => ['-o', 'ExitOnForwardFailure=yes', '-R', `${p}:127.0.0.1:${p}`]) : []
  const { cmd, args } = scriptCommand(t, starter, forwards)
  return {
    cmd,
    args,
    preamble: boot,
    runDirExpr: dExpr,
    async signal(sig) {
      await runRemoteScript(t, `d=${dExpr}; [ -f "$d/pid" ] && kill -${sig} "$(cat "$d/pid")" 2>/dev/null; exit 0`, { timeoutMs: 10000 })
    },
    async cleanup() {
      await runRemoteScript(t, `d=${dExpr}; rm -rf "$d"`, { timeoutMs: 15000 })
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Erkennung

export interface RemoteProbe {
  reachable: boolean
  /** Fehlertext, wenn nicht erreichbar. */
  detail: string | null
  os: string | null
  clis: { id: string; path: string }[]
  git: boolean
  folder: 'exists' | 'missing' | 'unknown'
  writable: boolean
}

export function parseProbe(out: string): Omit<RemoteProbe, 'reachable' | 'detail'> {
  const r: Omit<RemoteProbe, 'reachable' | 'detail'> = { os: null, clis: [], git: false, folder: 'unknown', writable: false }
  for (const line of out.split('\n')) {
    const l = line.trim()
    if (l.startsWith('os=')) r.os = l.slice(3) || null
    else if (l.startsWith('cli:')) {
      const [id, ...p] = l.slice(4).split('=')
      if (id === 'git') r.git = true
      else r.clis.push({ id, path: p.join('=') })
    } else if (l === 'dir=yes') r.folder = 'exists'
    else if (l === 'dir=no') r.folder = 'missing'
    else if (l === 'writable=yes') r.writable = true
  }
  return r
}

/**
 * Reste abgebrochener Läufe am Ziel wegräumen (App beendet oder abgestürzt, bevor cleanup lief): Laufordner im
 * Standard-Ort, älter als eine Stunde und ohne lebenden Prozess. Laufende Läufe bleiben unberührt.
 * Läufe mit eigenem Laufort (runBase bzw. LEITSTAND_REMOTE_RUN_BASE) erfasst der Sweep nicht.
 */
export const STALE_RUN_SWEEP = [
  'n=0; for d in "${TMPDIR:-/tmp}"/leitstand-run-*; do',
  '  [ -d "$d" ] && [ ! -L "$d" ] && [ -O "$d" ] || continue',
  '  [ -n "$(find "$d" -maxdepth 0 -mmin +60 2>/dev/null)" ] || continue',
  '  p=$(cat "$d/pid" 2>/dev/null); [ -n "$p" ] && kill -0 "$p" 2>/dev/null && continue',
  '  rm -rf "$d" && n=$((n+1))',
  'done; echo "swept=$n"'
].join('\n')

/** Skript: OS, CLIs, git, Ordner. Ändert nichts außer alten Laufordnern (STALE_RUN_SWEEP). */
export function probeScript(folder: string): string {
  return [
    REMOTE_PATH_EXPORT,
    STALE_RUN_SWEEP,
    'echo "os=$(uname -sm 2>/dev/null)"',
    `for c in ${[...REMOTE_CLIS, 'git'].join(' ')}; do p=$(command -v "$c" 2>/dev/null) && echo "cli:$c=$p"; done`,
    `if [ -d ${shq(folder)} ]; then echo dir=yes; else echo dir=no; fi`,
    `[ -w ${shq(folder)} ] && echo writable=yes`,
    'exit 0'
  ].join('\n')
}

/** Prüft einen SSH-Host: erreichbar (BatchMode, 5 s), CLIs, Ordner. */
export async function probeSsh(host: string, folder: string): Promise<RemoteProbe> {
  const reach = await runRemoteScript({ kind: 'ssh', host }, 'true', { sshOpts: ['-o', 'ConnectTimeout=5'], timeoutMs: 12000 })
  if (!reach) return { reachable: false, detail: tr('ssh missing or timed out'), os: null, clis: [], git: false, folder: 'unknown', writable: false }
  if (reach.code !== 0) {
    const msg = reach.stderr.trim().split('\n').slice(-2).join(' ') || tr('ssh exited with code {code}', { code: reach.code })
    return { reachable: false, detail: msg, os: null, clis: [], git: false, folder: 'unknown', writable: false }
  }
  const r = await runRemoteScript({ kind: 'ssh', host }, probeScript(folder), { timeoutMs: 15000 })
  if (!r || r.code !== 0) return { reachable: true, detail: r?.stderr.trim() || tr('Check on the target failed'), os: null, clis: [], git: false, folder: 'unknown', writable: false }
  return { reachable: true, detail: null, ...parseProbe(r.stdout) }
}

/** Prüft einen laufenden Container: CLIs und Ordner. */
export async function probeContainer(container: string, folder: string): Promise<RemoteProbe> {
  const r = await runRemoteScript({ kind: 'docker', host: container }, probeScript(folder), { timeoutMs: 15000 })
  if (!r) return { reachable: false, detail: tr('docker missing or timed out'), os: null, clis: [], git: false, folder: 'unknown', writable: false }
  if (r.code !== 0) return { reachable: false, detail: r.stderr.trim().split('\n').slice(-2).join(' ') || tr('docker exec exited with code {code}', { code: r.code }), os: null, clis: [], git: false, folder: 'unknown', writable: false }
  return { reachable: true, detail: null, ...parseProbe(r.stdout) }
}

/** Arbeitsordner am Ziel anlegen (mkdir -p). */
export async function ensureRemoteFolder(t: RemoteTarget, folder: string): Promise<{ ok: boolean; detail: string | null }> {
  const r = await runRemoteScript(t, `mkdir -p ${shq(folder)} && [ -d ${shq(folder)} ]`, { timeoutMs: 15000 })
  if (!r) return { ok: false, detail: tr('Target not reachable') }
  return r.code === 0 ? { ok: true, detail: null } : { ok: false, detail: r.stderr.trim() || `Code ${r.code}` }
}

// ---------------------------------------------------------------------------------------------
// Worktree am Ziel (git über ssh)

export interface RemoteWorktree {
  kind: 'worktree' | 'project'
  path: string
  branch: string | null
  note: string
}

/** Skript, das am Ziel einen Worktree neben dem Repo anlegt (<repo>.leitstand-worktrees/<threadId>) oder weiter nutzt. */
export function remoteWorktreeScript(projectPath: string, threadId: string, branch: string): string {
  const p = shq(projectPath)
  return [
    REMOTE_PATH_EXPORT,
    `[ -d ${p} ] || { echo "R=nofolder"; exit 0; }`,
    `top=$(git -C ${p} rev-parse --show-toplevel 2>/dev/null) || { echo "R=norepo"; exit 0; }`,
    // Ablage .leitstand/ nie mitcommitten (wie lokal excludeLeitstandDir)
    `ex=$(cd ${p} && cd "$(git rev-parse --git-common-dir 2>/dev/null)" && pwd -P) && { mkdir -p "$ex/info" && { grep -qxF '.leitstand/' "$ex/info/exclude" 2>/dev/null || echo '.leitstand/' >> "$ex/info/exclude"; }; }`,
    `git -C ${p} rev-parse --verify --quiet HEAD >/dev/null || { echo "R=nocommit"; exit 0; }`,
    `real=$(cd ${p} && pwd -P); topreal=$(cd "$top" && pwd -P)`,
    'sub=${real#"$topreal"}; sub=${sub#/}',
    `wt="$topreal.leitstand-worktrees/${threadId.replace(/[^A-Za-z0-9_-]/g, '')}"`,
    'if [ -n "$sub" ]; then cwd="$wt/$sub"; else cwd="$wt"; fi',
    'echo "WT=$wt"; echo "CWD=$cwd"',
    'if [ -e "$wt/.git" ]; then echo "R=reuse"; echo "B=$(git -C "$wt" rev-parse --abbrev-ref HEAD 2>/dev/null)"; exit 0; fi',
    'mkdir -p "$(dirname "$wt")" || { echo "R=fail"; exit 0; }',
    `if git -C "$topreal" rev-parse --verify --quiet ${shq(`refs/heads/${branch}`)} >/dev/null; then`,
    `  out=$(git -C "$topreal" worktree add "$wt" ${shq(branch)} 2>&1)`,
    'else',
    `  out=$(git -C "$topreal" worktree add "$wt" -b ${shq(branch)} 2>&1)`,
    'fi',
    'if [ $? -eq 0 ]; then echo "R=created"; else echo "R=fail"; echo "E=$(printf %s "$out" | tail -n 1)"; fi'
  ].join('\n')
}

export async function prepareRemoteWorktree(host: string, projectPath: string, threadId: string, branch: string): Promise<RemoteWorktree> {
  const plain = (note: string): RemoteWorktree => ({ kind: 'project', path: projectPath, branch: null, note })
  const r = await runRemoteScript({ kind: 'ssh', host }, remoteWorktreeScript(projectPath, threadId, branch), { timeoutMs: 60000 })
  if (!r || r.code !== 0) return plain(tr('{host} not reachable ({reason}) – the thread works directly in the project folder on the target.', { host, reason: r?.stderr.trim().split('\n').pop() || tr('timed out') }))
  const kv: Record<string, string> = {}
  for (const line of r.stdout.split('\n')) {
    const i = line.indexOf('=')
    if (i > 0) kv[line.slice(0, i)] = line.slice(i + 1)
  }
  switch (kv.R) {
    case 'nofolder':
      return plain(tr('Project folder {path} is missing on {host}.', { path: projectPath, host }))
    case 'norepo':
      return plain(tr('The project folder on {host} is not a Git repo – the thread works directly in the project folder.', { host }))
    case 'nocommit':
      return plain(tr('The Git repo on {host} has no commit yet – the thread works directly in the project folder.', { host }))
    case 'reuse':
      return { kind: 'worktree', path: kv.CWD, branch: kv.B || branch, note: tr('Keeps using worktree {worktree} on {host}.', { worktree: kv.WT, host }) }
    case 'created':
      return { kind: 'worktree', path: kv.CWD, branch, note: tr('Own worktree on {host}, branch {branch}.', { host, branch }) }
    default:
      return plain(tr('Could not create a worktree on {host} ({reason}) – the thread works directly in the project folder.', { host, reason: kv.E || tr('unknown') }))
  }
}

// ---------------------------------------------------------------------------------------------
// Terminal

/** Befehl für ein interaktives Terminal am Ort (für node-pty). */
export function terminalCommand(loc: WorkLocation): { cmd: string; args: string[] } | null {
  if (loc.kind === 'ssh' && loc.host)
    return { cmd: sshBin(), args: ['-t', '-o', 'ConnectTimeout=8', '-o', 'ServerAliveInterval=15', loc.host, `cd ${shq(loc.cwd)} 2>/dev/null || cd; exec "\${SHELL:-/bin/sh}" -l`] }
  if (loc.kind === 'docker' && loc.host)
    return {
      cmd: dockerBin(),
      args: ['exec', '-it', '-e', 'TERM=xterm-256color', loc.host, 'sh', '-c', `cd ${shq(loc.cwd)} 2>/dev/null; if command -v bash >/dev/null 2>&1; then exec bash -l; else exec sh -l; fi`]
    }
  return null
}
