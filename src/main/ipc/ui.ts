// IPC für Oberflächen-Funktionen (Darstellung, Konto, Dateiauswahl, Finder, Repos, Projekt löschen).
import { BrowserWindow, dialog, nativeTheme, shell } from 'electron'
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { homedir, userInfo } from 'node:os'
import { join, relative, resolve, isAbsolute } from 'node:path'
import type { RecentRepo, ThemeSource } from '@shared/api/ui'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { discardWarmRuns, runningThreadIds } from '../threads/manager'
import { removeToolImages } from '../threads/tool-images'
import { isCoordinatorBusy } from '../coordinator/coordinator'
import { handle } from './handle'
import { saveLocale } from '../locale'
import { t, tn } from '@shared/i18n'

const THEMES: ThemeSource[] = ['system', 'light', 'dark']
/** Übliche Ordner für Repos; nur eine Ebene tief, nur gelesen. */
const REPO_ROOTS = ['Projekte', 'Projects', 'Developer', 'dev', 'code', 'src', 'GitHub', 'repos', 'git']

/** Nur Pfade, die Leitstand selbst kennt: Projektordner, Datenordner, Worktrees von Threads. */
function isKnownPath(path: string): boolean {
  if (!isAbsolute(path)) return false
  const target = resolve(path)
  const repo = getRepo()
  const roots = [getCtx().dataDir, ...repo.listProjects(true).map((p) => p.path)]
  for (const p of repo.listProjects(true)) for (const t of repo.listThreads(p.id)) if (t.worktreePath) roots.push(t.worktreePath)
  // Nur genau diese Ordner, nichts darunter: sonst ließen sich .app-Bundles oder Symlinks im Projekt öffnen
  const real = (p: string): string => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  const t = real(target)
  return roots.some((r) => !!r && relative(real(r), t) === '')
}

let cachedFullName: string | null | undefined

function fullName(): string | null {
  if (cachedFullName !== undefined) return cachedFullName
  try {
    if (process.platform === 'darwin') cachedFullName = execFileSync('/usr/bin/id', ['-F'], { encoding: 'utf8', timeout: 2000 }).trim() || null
    else if (process.platform === 'linux') {
      // GECOS-Feld aus passwd („Vorname Nachname,Raum,…“)
      const line = execFileSync('getent', ['passwd', userInfo().username], { encoding: 'utf8', timeout: 2000 })
      cachedFullName = line.split(':')[4]?.split(',')[0]?.trim() || null
    } else cachedFullName = null
  } catch {
    cachedFullName = null
  }
  return cachedFullName
}

function gitTime(dir: string): number | null {
  const git = join(dir, '.git')
  if (!existsSync(git)) return null
  for (const f of ['index', 'HEAD', '']) {
    try {
      return statSync(f ? join(git, f) : git).mtimeMs
    } catch {
      /* nächster Versuch */
    }
  }
  return null
}

function recentRepos(): RecentRepo[] {
  const known = new Set(getRepo().listProjects(true).map((p) => resolve(p.path)))
  const out: RecentRepo[] = []
  for (const root of REPO_ROOTS) {
    const base = join(homedir(), root)
    let entries: string[]
    try {
      entries = readdirSync(base)
    } catch {
      continue
    }
    for (const name of entries) {
      if (name.startsWith('.')) continue
      const dir = join(base, name)
      if (known.has(resolve(dir))) continue
      const t = gitTime(dir)
      if (t !== null) out.push({ path: dir, name, updatedAt: new Date(t).toISOString() })
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12)
}

export function registerUiIpc(): void {
  handle('ui.setThemeSource', (source) => {
    nativeTheme.themeSource = THEMES.includes(source) ? source : 'system'
    const bg = nativeTheme.shouldUseDarkColors ? '#0E0E10' : '#FFFFFF'
    for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed()) w.setBackgroundColor(bg)
  })

  handle('ui.setLocale', (locale) => saveLocale(locale))

  handle('ui.account', () => ({ userName: userInfo().username, fullName: fullName() }))

  handle('ui.pickFiles', async (kind) => {
    const win = BrowserWindow.getFocusedWindow()
    const opts: Electron.OpenDialogOptions = {
      title: kind === 'images' ? t('Attach images') : t('Attach files'),
      properties: ['openFile', 'multiSelections'],
      filters: kind === 'images' ? [{ name: t('Images'), extensions: ['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'svg'] }] : undefined
    }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return res.canceled ? [] : res.filePaths
  })

  handle('ui.revealPath', (path) => {
    if (!path || !isKnownPath(path) || !existsSync(path)) return false
    shell.showItemInFolder(path)
    return true
  })

  handle('ui.openFolder', async (path) => {
    // Nur Ordner: eine Datei per openPath zu öffnen könnte ein Programm starten
    // .app-Bundles sind auch Ordner: deshalb nur genau bekannte Orte (Projekte, Datenordner, Worktrees)
    if (!path || !isKnownPath(path) || !existsSync(path) || !statSync(path).isDirectory()) return false
    return (await shell.openPath(path)) === ''
  })

  handle('ui.recentRepos', () => recentRepos())
  handle('ui.closeWindow', () => {
    BrowserWindow.getFocusedWindow()?.close()
  })

  handle('projects.listArchived', () => getRepo().listProjects(true).filter((p) => p.archived))

  handle('projects.delete', (projectId) => {
    const repo = getRepo()
    const project = repo.getProject(projectId)
    if (!project) throw new Error(t('Project not found'))
    if (project.lockedByDevice) throw new Error(t('The project is running on {device} right now. Bring it back first, then delete it.', { device: project.lockedByDevice }))
    // Auch Threads, die auf eine Karte warten (needs_you), haben einen lebenden Harness-Prozess
    const active = new Set([...runningThreadIds(projectId, true), ...repo.listThreads(projectId).filter((t) => t.status === 'running' || t.status === 'queued').map((t) => t.id)])
    if (isCoordinatorBusy(projectId)) throw new Error(t('The coordinator is working in this project right now. Wait or stop it first, then delete.'))
    if (active.size) throw new Error(tn(active.size, '{count} thread is still running in this project. Stop it first, then delete.', '{count} threads are still running in this project. Stop them first, then delete.'))
    // Vorgewärmte Harness-Prozesse der Threads gleich beenden statt erst nach Ablauf
    for (const t of repo.listThreads(projectId)) void discardWarmRuns(t.id)
    void discardWarmRuns(`coordinator:${projectId}`)
    // für das Aufräumen der Werkzeug-Bilder nach dem Löschen
    const threadIds = repo.listThreads(projectId).map((t) => t.id)
    repo.db.transaction(() => {
      // Tabellen ohne Fremdschlüssel von Hand, der Rest folgt per ON DELETE CASCADE
      repo.db.prepare('DELETE FROM location_checks WHERE project_id = ?').run(projectId)
      repo.db.prepare('DELETE FROM location_containers WHERE project_id = ?').run(projectId)
      repo.db.prepare('DELETE FROM projects WHERE id = ?').run(projectId)
      // Abgleich für dieses Projekt aus, sonst legt die nächste Änderung eines anderen Geräts es neu an
      repo.db.prepare("UPDATE sync_objects SET active = 0 WHERE local_kind = 'project' AND local_id = ?").run(projectId)
    })()
    // Bilder aus Werkzeug-Ergebnissen liegen im Datenordner, nicht in der DB: mit entfernen
    try {
      removeToolImages(getCtx().dataDir, projectId, threadIds)
    } catch (err) {
      console.warn('[projects] tool images not removed:', err instanceof Error ? err.message : err)
    }
    emitUi({ type: 'projects.changed' })
  })
}
