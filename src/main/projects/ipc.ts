// IPC der Projekt-Werkzeuge: Thread verschieben, angeheftete Dateien, Speicher, Harness verbinden, Artefakte nachschlagen.
import { spawn } from 'node:child_process'
import { homedir } from 'node:os'
import { BrowserWindow, clipboard, dialog, type OpenDialogOptions } from 'electron'
import type { ArtifactLookup } from '@shared/api/project-tools'
import { getRepo } from '../context'
import { applyBinaryOverrides, binaryStates, isHarnessId, setCustomBinary } from '../harness/binaries'
import { LOGIN_COMMANDS } from '../harness/login'
import { refreshHarnesses } from '../harness/registry'
import { HARNESS_LABELS } from '@shared/types'
import { handle } from '../ipc/handle'
import { moveTargets, moveThread } from './move-thread'
import { addPin, listPins, removePin } from './pins'
import { getNotifyPrefs, setNotifyPrefs } from './notify-prefs'
import { cleanWorktrees, projectStorage } from './storage'
import { t } from '@shared/i18n'

async function openDialog(opts: OpenDialogOptions): Promise<string[]> {
  const win = BrowserWindow.getFocusedWindow()
  const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
  return res.canceled ? [] : res.filePaths
}

function lookupArtifacts(ids: string[]): ArtifactLookup[] {
  const repo = getRepo()
  const deleted = repo.db.prepare("SELECT 1 FROM events WHERE type = 'artifact.deleted' AND json_extract(payload, '$.artifactId') = ? LIMIT 1")
  return (Array.isArray(ids) ? ids : [])
    .filter((id): id is string => typeof id === 'string' && !!id)
    .slice(0, 200)
    .map((id) => {
      const artifact = repo.getArtifact(id)
      return { id, artifact, deleted: !artifact && !!deleted.get(id) }
    })
}

export function registerProjectToolsIpc(): void {
  applyBinaryOverrides()

  handle('threads.moveTargets', (threadId) => moveTargets(threadId))
  handle('threads.move', (threadId, targetProjectId) => moveThread(threadId, targetProjectId))

  handle('projects.notify.get', (projectId) => getNotifyPrefs(projectId))
  handle('projects.notify.set', (projectId, patch) => setNotifyPrefs(projectId, patch))
  handle('projects.pins.list', (projectId) => listPins(projectId))
  handle('projects.pins.add', (projectId, path) => addPin(projectId, path))
  handle('projects.pins.remove', (projectId, path) => removePin(projectId, path))
  handle('projects.pins.pick', async (projectId) => {
    const p = getRepo().getProject(projectId)
    if (!p) throw new Error(t('Project not found'))
    const files = await openDialog({ title: t('Pin file'), defaultPath: p.path, properties: ['openFile', 'openDirectory', 'multiSelections'] })
    const problems: string[] = []
    for (const f of files) {
      try {
        addPin(projectId, f)
      } catch (err) {
        problems.push((err as Error).message)
      }
    }
    if (problems.length && problems.length === files.length) throw new Error(problems[0])
    return listPins(projectId)
  })

  handle('projects.storage', (projectId) => projectStorage(projectId))
  handle('projects.cleanWorktrees', (projectId, paths) => cleanWorktrees(projectId, paths))

  handle('harness.loginCommand', (id) => {
    if (!isHarnessId(id)) throw new Error(t('Unknown harness'))
    const c = LOGIN_COMMANDS[id]
    return { harness: id, label: HARNESS_LABELS[id], command: c.command, after: t(c.after), optional: id === 'opencode' }
  })
  handle('harness.openLoginTerminal', async (id) => {
    if (!isHarnessId(id)) throw new Error(t('Unknown harness'))
    const command = LOGIN_COMMANDS[id].command
    // Nur Terminal öffnen und den Befehl bereitlegen – ausgeführt wird er vom Nutzer selbst.
    clipboard.writeText(command)
    const opened = await openTerminal(homedir())
    return { opened, command }
  })
  handle('harness.binaryPaths', () => binaryStates())
  handle('harness.pickBinary', async (id) => {
    if (!isHarnessId(id)) throw new Error(t('Unknown harness'))
    const [file] = await openDialog({ title: t('Choose path to {harness}', { harness: HARNESS_LABELS[id] }), defaultPath: process.platform === 'win32' ? homedir() : '/usr/local/bin', properties: ['openFile', 'showHiddenFiles', 'treatPackageAsDirectory'] })
    if (!file) return null
    setCustomBinary(id, file)
    return refreshHarnesses()
  })
  handle('harness.resetBinary', async (id) => {
    if (!isHarnessId(id)) throw new Error(t('Unknown harness'))
    setCustomBinary(id, null)
    return refreshHarnesses()
  })

  handle('artifacts.lookup', (ids) => lookupArtifacts(ids))
}

/** Terminal im Ordner öffnen: macOS Terminal.app, Windows PowerShell im eigenen Fenster, Linux das Standard-Terminal. */
function openTerminal(dir: string): Promise<boolean> {
  const tries: [string, string[]][] =
    process.platform === 'darwin'
      ? [['open', ['-a', 'Terminal', dir]]]
      : process.platform === 'win32'
        ? [['cmd.exe', ['/d', '/c', 'start', '""', '/D', dir, 'powershell.exe', '-NoLogo']]]
        : [['x-terminal-emulator', []], ['gnome-terminal', ['--working-directory=' + dir]], ['konsole', ['--workdir', dir]], ['xfce4-terminal', ['--working-directory=' + dir]], ['xterm', []]]
  return tries.reduce<Promise<boolean>>(
    (prev, [cmd, args]) =>
      prev.then((ok) => ok || new Promise<boolean>((resolve) => {
        try {
          const child = spawn(cmd, args, { cwd: dir, detached: true, stdio: 'ignore', windowsHide: false })
          child.once('error', () => resolve(false))
          child.once('spawn', () => {
            child.unref()
            resolve(true)
          })
        } catch {
          resolve(false)
        }
      })),
    Promise.resolve(false)
  )
}
