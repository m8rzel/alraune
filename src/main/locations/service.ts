// Arbeitsorte prüfen, SSH-Hosts auflisten, Docker-Container fürs Projekt anlegen, Project.location setzen.
// Ohne Electron (getRepo/getCtx aus context.ts), damit Tests ihn nutzen können.
import { existsSync, readFileSync, accessSync, constants } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DockerContainer, LocationCheck, SshHostOption } from '@shared/api/locations'
import type { Project } from '@shared/types'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { nowIso } from '../db/db'
import { slugify } from '../db/repo'
import { findTailscaleCli, readStatus } from '../handoff/tailscale'
import { workLocationFor } from '../harness/types'
import { findBinary } from '../harness/util'
import { createProjectContainer, dockerStatus, inspectContainer, LOGIN_MOUNT_ROOT, mountsCover } from './docker'
import { ensureRemoteFolder, probeContainer, probeSsh, REMOTE_CLIS } from './remote'
import { probeRemoteHarnesses } from './remote-harness'
import { t } from '@shared/i18n'

/** Host-Aliasse aus einer ssh_config (ohne Muster wie * ? !). Include wird nicht verfolgt. */
export function parseSshConfigHosts(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    const m = line.match(/^host\s+(.+)$/i)
    if (!m) continue
    for (const h of m[1].split(/\s+/)) if (h && !/[*?!]/.test(h) && !out.includes(h)) out.push(h)
  }
  return out
}

export async function listSshHosts(): Promise<SshHostOption[]> {
  const res: SshHostOption[] = []
  const cfg = join(homedir(), '.ssh', 'config')
  if (existsSync(cfg)) {
    try {
      for (const h of parseSshConfigHosts(readFileSync(cfg, 'utf8'))) res.push({ host: h, label: h, source: 'ssh-config', online: null, os: null })
    } catch {
      /* nicht lesbar */
    }
  }
  if (findTailscaleCli()) {
    try {
      const st = await readStatus()
      for (const p of st.peers) {
        const host = p.dnsName ?? p.ipv4
        if (!host || res.some((r) => r.host === host || r.host === p.hostname)) continue
        res.push({ host, label: `${p.name} (Tailscale)`, source: 'tailscale', online: p.online, os: p.os })
      }
    } catch {
      /* Tailscale aus */
    }
  }
  return res
}

function projectOrThrow(projectId: string): Project {
  const p = getRepo().getProject(projectId)
  if (!p) throw new Error(t('Project not found'))
  return p
}

/** Prüft einen Arbeitsort für ein Projekt. Nur lesend. */
export async function checkLocation(projectId: string, location: string): Promise<LocationCheck> {
  const project = projectOrThrow(projectId)
  const loc = workLocationFor(location, project.path)
  const base: LocationCheck = {
    location,
    ok: false,
    reachable: false,
    detail: null,
    clis: [],
    folder: 'unknown',
    folderPath: project.path,
    writable: false,
    os: null,
    checkedAt: nowIso()
  }
  let r: LocationCheck
  if (loc.kind === 'local') {
    const clis = REMOTE_CLIS.map((id) => ({ id, path: findBinary(id) })).filter((c): c is { id: (typeof REMOTE_CLIS)[number]; path: string } => !!c.path)
    let writable = false
    try {
      accessSync(project.path, constants.W_OK)
      writable = true
    } catch {
      /* nein */
    }
    r = { ...base, reachable: true, clis, folder: existsSync(project.path) ? 'exists' : 'missing', writable, os: process.platform }
  } else if (loc.kind === 'docker') {
    const st = await dockerStatus()
    if (!st.available) r = { ...base, detail: st.detail }
    else {
      const c = await inspectContainer(loc.host!)
      if (!c.exists) r = { ...base, detail: t('Container {name} does not exist.', { name: loc.host }), running: false }
      else if (!c.running) r = { ...base, detail: t('Container {name} is stopped.', { name: loc.host }), running: false, image: c.image }
      else {
        const p = await probeContainer(loc.host!, project.path)
        const mounted = mountsCover(c.mounts, project.path)
        const logins = c.mounts.filter((m) => m.destination.startsWith(`${LOGIN_MOUNT_ROOT}/`)).map((m) => m.destination.split('/')[2])
        r = { ...base, ...p, running: true, mounted, logins, image: c.image, detail: p.detail ?? (mounted ? null : t('The project folder is not mounted at the same path.')) }
      }
    }
  } else if (loc.kind === 'ssh') {
    const p = await probeSsh(loc.host!, project.path)
    r = { ...base, ...p }
    // Harness-Status am Ziel (installiert, Version, angemeldet?) – nur lesend
    if (p.reachable) r.harnesses = (await probeRemoteHarnesses({ kind: 'ssh', host: loc.host! })) ?? undefined
  } else r = { ...base, detail: t('The “cloud” location is not supported yet.') }

  r.ok = r.reachable && r.folder === 'exists' && r.clis.length > 0 && (loc.kind !== 'docker' || r.mounted === true)
  if (r.reachable && !r.detail) {
    if (r.folder === 'missing') r.detail = t('Working folder {path} is missing at this location.', { path: project.path })
    else if (!r.clis.length) r.detail = t('No CLI found (claude, codex, gemini, opencode, grok).')
  }
  saveCheck(projectId, r)
  return r
}

function saveCheck(projectId: string, r: LocationCheck): void {
  try {
    getRepo()
      .db.prepare(
        'INSERT INTO location_checks (project_id, location, result_json, checked_at) VALUES (?, ?, ?, ?) ON CONFLICT(project_id, location) DO UPDATE SET result_json = excluded.result_json, checked_at = excluded.checked_at'
      )
      .run(projectId, r.location, JSON.stringify(r), r.checkedAt)
    // Offene Threads/Einstellungen laden den Ziel-Status neu
    emitUi({ type: 'project.updated', projectId })
  } catch (err) {
    console.error('[locations] check not saved:', err)
  }
}

export function lastCheck(projectId: string, location: string): LocationCheck | null {
  try {
    const row = getRepo().db.prepare('SELECT result_json FROM location_checks WHERE project_id = ? AND location = ?').get(projectId, location) as { result_json: string } | undefined
    return row ? (JSON.parse(row.result_json) as LocationCheck) : null
  } catch {
    return null
  }
}

export async function ensureFolder(projectId: string, location: string): Promise<LocationCheck> {
  const project = projectOrThrow(projectId)
  const loc = workLocationFor(location, project.path)
  if (loc.kind !== 'ssh' || !loc.host) throw new Error(t('Folders can only be created for SSH locations.'))
  const r = await ensureRemoteFolder({ kind: 'ssh', host: loc.host }, project.path)
  if (!r.ok) throw new Error(t('Could not create the folder: {error}', { error: r.detail }))
  return checkLocation(projectId, location)
}

export function containerNameFor(project: Project): string {
  const slug = slugify(project.name).slice(0, 30).replace(/-+$/, '') || 'projekt'
  return `leitstand-${slug}-${project.id.slice(-6).toLowerCase().replace(/[^a-z0-9]/g, '')}`
}

export async function createContainerFor(projectId: string, image: string, opts: { mountLogins?: boolean } = {}): Promise<DockerContainer> {
  const project = projectOrThrow(projectId)
  if (!existsSync(project.path)) throw new Error(t('Project folder {path} is missing.', { path: project.path }))
  const name = containerNameFor(project)
  const c = await createProjectContainer({
    name,
    image,
    projectId,
    projectPath: project.path,
    worktreesDir: join(getCtx().dataDir, 'worktrees', projectId),
    mountLogins: opts.mountLogins === true
  })
  getRepo().db.prepare('INSERT OR REPLACE INTO location_containers (container, project_id, image, created_at) VALUES (?, ?, ?, ?)').run(name, projectId, image, nowIso())
  return c
}

export function setProjectLocation(projectId: string, location: string): Project {
  projectOrThrow(projectId)
  const loc = workLocationFor(location, '/')
  if (loc.kind === 'cloud') throw new Error(t('The “cloud” location is not supported yet.'))
  const value = loc.kind === 'local' ? 'local' : `${loc.kind}:${loc.host}`
  return getRepo().updateProject(projectId, { location: value })
}
