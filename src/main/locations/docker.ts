// Docker auf diesem Mac: Erkennung, Images, Container für Projekte anlegen/starten.
// Kein Image wird ungefragt gezogen – pullImage läuft nur auf ausdrücklichen Klick in der Oberfläche.
// Keine Electron-Abhängigkeit.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, sep } from 'node:path'
import { childPathEnv } from '../harness/util'
import { dockerBin } from './remote'
import { t } from '@shared/i18n'

export interface DockerStatusInfo {
  available: boolean
  version: string | null
  context: string | null
  detail: string | null
}

export interface DockerImageInfo {
  ref: string
  size: string
}

export interface DockerContainerInfo {
  name: string
  image: string
  running: boolean
  status: string
  /** Label leitstand.project, wenn der Leitstand den Container angelegt hat. */
  leitstandProject: string | null
}

export interface DockerMount {
  source: string
  destination: string
}

function docker(args: string[], timeoutMs = 15000): Promise<{ code: number; stdout: string; stderr: string } | null> {
  return new Promise((resolve) => {
    execFile(dockerBin(), args, { timeout: timeoutMs, env: { ...process.env, PATH: childPathEnv() }, maxBuffer: 8 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err && (err as NodeJS.ErrnoException).code === 'ENOENT') return resolve(null)
      if (err && err.killed) return resolve({ code: 124, stdout: String(stdout), stderr: t('timed out') })
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : 1) : 0
      resolve({ code, stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

const lastLine = (s: string) => s.trim().split('\n').filter(Boolean).pop() ?? ''

/** Erlaubte Image-Referenz (Registry/Name:Tag@Digest) und Container-Namen. */
export const IMAGE_RE = /^[a-z0-9][a-z0-9._/:@-]*$/i
export const CONTAINER_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/

export async function dockerStatus(): Promise<DockerStatusInfo> {
  const r = await docker(['info', '--format', '{{.ServerVersion}}\t{{.Name}}'], 10000)
  if (!r) return { available: false, version: null, context: null, detail: t('Docker is not installed') }
  if (r.code !== 0) return { available: false, version: null, context: null, detail: lastLine(r.stderr) || t('Docker is not running') }
  const ctx = await docker(['context', 'show'], 5000)
  const [version] = r.stdout.trim().split('\t')
  return { available: true, version: version || null, context: ctx && ctx.code === 0 ? ctx.stdout.trim() || null : null, detail: null }
}

export async function listImages(): Promise<DockerImageInfo[]> {
  const r = await docker(['images', '--format', '{{.Repository}}:{{.Tag}}\t{{.Size}}'])
  if (!r || r.code !== 0) return []
  return r.stdout
    .split('\n')
    .map((l) => l.split('\t'))
    .filter(([ref]) => ref && !ref.includes('<none>'))
    .map(([ref, size]) => ({ ref, size: size ?? '' }))
}

export function parseContainers(out: string): DockerContainerInfo[] {
  return out
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      const [name, image, state, status, labels] = l.split('\t')
      const m = (labels ?? '').match(/(?:^|,)leitstand\.project=([^,]+)/)
      return { name, image, running: state === 'running', status: status ?? '', leitstandProject: m ? m[1] : null }
    })
}

export async function listContainers(): Promise<DockerContainerInfo[]> {
  const r = await docker(['ps', '-a', '--format', '{{.Names}}\t{{.Image}}\t{{.State}}\t{{.Status}}\t{{.Labels}}'])
  if (!r || r.code !== 0) return []
  return parseContainers(r.stdout)
}

/** Image laden (nur auf ausdrücklichen Wunsch). Kann Minuten dauern. */
export async function pullImage(image: string): Promise<{ ok: boolean; detail: string }> {
  if (!IMAGE_RE.test(image)) return { ok: false, detail: t('Invalid image name') }
  const r = await docker(['pull', image], 15 * 60 * 1000)
  if (!r) return { ok: false, detail: t('Docker is not installed') }
  return r.code === 0 ? { ok: true, detail: lastLine(r.stdout) || 'geladen' } : { ok: false, detail: lastLine(r.stderr) || `Code ${r.code}` }
}

export async function inspectContainer(name: string): Promise<{ exists: boolean; running: boolean; image: string | null; mounts: DockerMount[] }> {
  if (!CONTAINER_RE.test(name)) return { exists: false, running: false, image: null, mounts: [] }
  const r = await docker(['inspect', '--type', 'container', '--format', '{{.State.Running}}\t{{.Config.Image}}\t{{json .Mounts}}', name], 10000)
  if (!r || r.code !== 0) return { exists: false, running: false, image: null, mounts: [] }
  const [running, image, mountsJson] = r.stdout.trim().split('\t')
  let mounts: DockerMount[] = []
  try {
    mounts = (JSON.parse(mountsJson || '[]') as Array<{ Source?: string; Destination?: string }>).map((m) => ({ source: m.Source ?? '', destination: m.Destination ?? '' }))
  } catch {
    /* leer */
  }
  return { exists: true, running: running === 'true', image: image || null, mounts }
}

/** Liegt `path` unter einem Bind-Mount, der im Container unter demselben Pfad erscheint? */
export function mountsCover(mounts: DockerMount[], path: string): boolean {
  return mounts.some((m) => m.source === m.destination && (path === m.source || path.startsWith(m.source.endsWith(sep) ? m.source : m.source + sep)))
}

export async function containerMountsPath(name: string, path: string): Promise<boolean> {
  const c = await inspectContainer(name)
  return c.exists && mountsCover(c.mounts, path)
}

/** Ordner im Container, unter dem Login-Dateien read-only liegen (je CLI ein Unterordner). */
export const LOGIN_MOUNT_ROOT = '/leitstand-logins'

export interface LoginMount {
  cli: 'codex' | 'claude' | 'gemini' | 'opencode'
  /** Datei auf diesem Mac. */
  hostPath: string
  /** Ziel im Container (read-only). */
  containerPath: string
  exists: boolean
  /** Warum es fehlt, z. B. Login im macOS-Schlüsselbund. */
  note: string | null
}

/**
 * Login-Dateien der CLIs, die read-only in einen Container eingehängt werden können – nur einzelne Dateien,
 * keine Verläufe oder Einstellungen. Claude Code legt den Login auf macOS im Schlüsselbund ab; dann gibt es keine Datei.
 */
export function loginMountCandidates(env: NodeJS.ProcessEnv = process.env, home = homedir()): LoginMount[] {
  const codexHome = env.CODEX_HOME || join(home, '.codex')
  const claudeHome = env.CLAUDE_CONFIG_DIR || join(home, '.claude')
  const xdg = env.XDG_DATA_HOME || join(home, '.local/share')
  const list: Array<Omit<LoginMount, 'exists' | 'note'> & { missingNote: string }> = [
    { cli: 'codex', hostPath: join(codexHome, 'auth.json'), containerPath: `${LOGIN_MOUNT_ROOT}/codex/auth.json`, missingNote: t('Codex is not signed in (`codex login`).') },
    {
      cli: 'claude',
      hostPath: join(claudeHome, '.credentials.json'),
      containerPath: `${LOGIN_MOUNT_ROOT}/claude/.credentials.json`,
      missingNote: t('On macOS, Claude Code stores the login in the Keychain – no file to mount.')
    },
    { cli: 'gemini', hostPath: join(home, '.gemini', 'oauth_creds.json'), containerPath: `${LOGIN_MOUNT_ROOT}/gemini/oauth_creds.json`, missingNote: t('Gemini CLI is not signed in.') },
    { cli: 'opencode', hostPath: join(xdg, 'opencode', 'auth.json'), containerPath: `${LOGIN_MOUNT_ROOT}/opencode/auth.json`, missingNote: t('OpenCode has no credentials.') }
  ]
  return list.map(({ missingNote, ...m }) => {
    let exists = false
    try {
      exists = existsSync(m.hostPath) && statSync(m.hostPath).isFile()
    } catch {
      exists = false
    }
    return { ...m, exists, note: exists ? null : missingNote }
  })
}

/** docker-Argumente für die read-only-Logins (nur vorhandene Dateien). */
export function loginMountArgs(mounts: LoginMount[]): string[] {
  return mounts.filter((m) => m.exists).flatMap((m) => ['-v', `${m.hostPath}:${m.containerPath}:ro`])
}

/**
 * Container für ein Projekt anlegen und starten: Projektordner und Worktree-Ordner unter demselben Pfad eingebunden,
 * Arbeitsordner = Projektordner, hält sich mit `tail -f /dev/null` am Leben. Logins der CLIs werden nie kopiert; mit
 * mountLogins werden nur die Login-Dateien read-only unter /leitstand-logins eingehängt (Boot-Skript in remote.ts verlinkt sie).
 */
export async function createProjectContainer(opts: {
  name: string
  image: string
  projectId: string
  projectPath: string
  worktreesDir: string
  /** Nur auf ausdrücklichen Haken des Nutzers: Login-Dateien read-only einhängen (Standard aus). */
  mountLogins?: boolean
}): Promise<DockerContainerInfo> {
  if (!IMAGE_RE.test(opts.image)) throw new Error(t('Invalid image name'))
  if (!CONTAINER_RE.test(opts.name)) throw new Error(t('Invalid container name'))
  mkdirSync(opts.worktreesDir, { recursive: true })
  const args = [
    'create',
    '--pull',
    'never', // nie still ein Image ziehen
    '--name',
    opts.name,
    '--label',
    `leitstand.project=${opts.projectId}`,
    '--add-host',
    'host.docker.internal:host-gateway',
    '-v',
    `${opts.projectPath}:${opts.projectPath}`,
    '-v',
    `${opts.worktreesDir}:${opts.worktreesDir}`,
    ...(opts.mountLogins ? ['--label', 'leitstand.logins=ro', ...loginMountArgs(loginMountCandidates())] : []),
    '-w',
    opts.projectPath,
    '--entrypoint',
    'tail',
    opts.image,
    '-f',
    '/dev/null'
  ]
  const c = await docker(args, 60000)
  if (!c) throw new Error(t('Docker is not installed'))
  if (c.code !== 0) {
    const msg = lastLine(c.stderr)
    if (/No such image|Unable to find image|pull access denied/i.test(msg)) throw new Error(t('Image {image} is not available locally – use “Pull image” first.', { image: opts.image }))
    throw new Error(msg || t('docker create exited with code {code}', { code: c.code }))
  }
  await startContainer(opts.name)
  return { name: opts.name, image: opts.image, running: true, status: 'Up', leitstandProject: opts.projectId }
}

/**
 * Container entfernen (docker rm -f) – nur einen, den der Leitstand selbst angelegt hat (Label leitstand.project).
 * Eingebundene Ordner bleiben, sie liegen auf dem Mac; verloren geht nur, was im Container selbst geändert wurde.
 */
export async function removeContainer(name: string): Promise<void> {
  if (!CONTAINER_RE.test(name)) throw new Error(t('Invalid container name'))
  const own = await docker(['inspect', '--type', 'container', '--format', '{{index .Config.Labels "leitstand.project"}}', name], 10000)
  if (!own) throw new Error(t('Docker is not installed'))
  if (own.code !== 0) throw new Error(lastLine(own.stderr) || t('Container not found'))
  if (!own.stdout.trim() || own.stdout.trim() === '<no value>') throw new Error(t('This container was not created by the app – it stays'))
  const r = await docker(['rm', '-f', name], 60000)
  if (!r) throw new Error(t('Docker is not installed'))
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || t('docker rm exited with code {code}', { code: r.code }))
}

export async function startContainer(name: string): Promise<void> {
  if (!CONTAINER_RE.test(name)) throw new Error(t('Invalid container name'))
  const r = await docker(['start', name], 60000)
  if (!r) throw new Error(t('Docker is not installed'))
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || t('docker start exited with code {code}', { code: r.code }))
}
