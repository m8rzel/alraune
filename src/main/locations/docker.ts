// Docker auf diesem Mac: Erkennung, Images, Container für Projekte anlegen/starten.
// Kein Image wird ungefragt gezogen – pullImage läuft nur auf ausdrücklichen Klick in der Oberfläche.
// Keine Electron-Abhängigkeit.
import { execFile } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { sep } from 'node:path'
import { childPathEnv } from '../harness/util'
import { dockerBin } from './remote'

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
      if (err && err.killed) return resolve({ code: 124, stdout: String(stdout), stderr: 'Zeitüberschreitung' })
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
  if (!r) return { available: false, version: null, context: null, detail: 'Docker ist nicht installiert' }
  if (r.code !== 0) return { available: false, version: null, context: null, detail: lastLine(r.stderr) || 'Docker läuft nicht' }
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
  if (!IMAGE_RE.test(image)) return { ok: false, detail: 'Ungültiger Image-Name' }
  const r = await docker(['pull', image], 15 * 60 * 1000)
  if (!r) return { ok: false, detail: 'Docker ist nicht installiert' }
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

/**
 * Container für ein Projekt anlegen und starten: Projektordner und Worktree-Ordner unter demselben Pfad eingebunden,
 * Arbeitsordner = Projektordner, hält sich mit `tail -f /dev/null` am Leben. Logins der CLIs werden NICHT kopiert.
 */
export async function createProjectContainer(opts: { name: string; image: string; projectId: string; projectPath: string; worktreesDir: string }): Promise<DockerContainerInfo> {
  if (!IMAGE_RE.test(opts.image)) throw new Error('Ungültiger Image-Name')
  if (!CONTAINER_RE.test(opts.name)) throw new Error('Ungültiger Container-Name')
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
    '-w',
    opts.projectPath,
    '--entrypoint',
    'tail',
    opts.image,
    '-f',
    '/dev/null'
  ]
  const c = await docker(args, 60000)
  if (!c) throw new Error('Docker ist nicht installiert')
  if (c.code !== 0) {
    const msg = lastLine(c.stderr)
    if (/No such image|Unable to find image|pull access denied/i.test(msg)) throw new Error(`Image ${opts.image} liegt nicht lokal vor – erst „Image laden“.`)
    throw new Error(msg || `docker create beendet mit Code ${c.code}`)
  }
  await startContainer(opts.name)
  return { name: opts.name, image: opts.image, running: true, status: 'Up', leitstandProject: opts.projectId }
}

export async function startContainer(name: string): Promise<void> {
  if (!CONTAINER_RE.test(name)) throw new Error('Ungültiger Container-Name')
  const r = await docker(['start', name], 60000)
  if (!r) throw new Error('Docker ist nicht installiert')
  if (r.code !== 0) throw new Error(lastLine(r.stderr) || `docker start beendet mit Code ${r.code}`)
}
