// IPC of the project tools: move thread, pinned files, memory, connect harness, look up artifacts.
import { homedir } from 'node:os'
import { BrowserWindow, clipboard, dialog, type OpenDialogOptions } from 'electron'
import type { ArtifactLookup } from '@shared/api/project-tools'
import { emitUi } from '../bus'
import { getCtx, getRepo } from '../context'
import { cloneRepo, defaultCloneDir } from '../github/service'
import { onDevice, peers, type PeerHub } from '../handoff/peers'
import { applyBinaryOverrides, binaryStates, isHarnessId, setCustomBinary } from '../harness/binaries'
import { LOGIN_COMMANDS } from '../harness/login'
import { openTerminal } from '../harness/open-terminal'
import { refreshHarnesses } from '../harness/registry'
import { HARNESS_LABELS } from '@shared/types'
import { SCHEDULE_HERE } from '@shared/api/hub'
import { handle } from '../ipc/handle'
import { chosenProjectsDir, projectsDirSetting, setProjectsDir } from './default-dir'
import { syncProject } from './folder-sync'
import { createFolderTools } from './folders'
import { createSetUps } from './set-up'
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
  handle('projects.defaultDir', () => projectsDirSetting(getRepo()))
  handle('projects.setDefaultDir', (path) => setProjectsDir(getRepo(), getCtx().dataDir, path))
  // New project from the phone app or another computer (handoff/remote.ts), and from here on another computer
  const folders = createFolderTools({ repo: getRepo(), dataDir: getCtx().dataDir, start: defaultCloneDir, projectsDir: () => chosenProjectsDir(getRepo()) })
  handle('projects.folders', (path, deviceId) => onDevice(deviceId, 'projects.folders', [path], () => folders.list(path)))
  handle('projects.makeFolder', (parent, name, deviceId) => onDevice(deviceId, 'projects.makeFolder', [parent, name], () => folders.make(parent, name)))
  handle('projects.addFolder', async (input) => {
    const p = await folders.add(input)
    emitUi({ type: 'projects.changed' })
    return p
  })
  const setUps = createSetUps({ repo: getRepo(), folders, clone: cloneRepo, changed: () => emitUi({ type: 'projects.changed' }) })
  handle('projects.setUp', (input) => setUps.setUp(input))
  handle('projects.settle', (id) => setUps.settle(id))
  const hub = (): PeerHub => {
    const h = peers()
    if (!h) throw new Error(t('Unknown device', undefined, 'handoff'))
    return h
  }
  handle('projects.devices', () => [{ id: SCHEDULE_HERE, name: getRepo().listDevices().find((d) => d.isSelf)?.name || getCtx().deviceName, state: 'ready' }, ...(peers()?.projectDevices() ?? [])])
  handle('projects.createOn', (deviceId, input) => hub().createProject(deviceId, input))
  handle('projects.settleOn', (deviceId, id) => hub().settleProject(deviceId, id))
  handle('projects.folderSync', (projectId) => syncProject(projectId))
  handle('projects.updateFolder', async (projectId) => void (await syncProject(projectId, { minGapMs: 0, byUser: true })))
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
    // Only open a terminal and prepare the command – the user runs it themselves.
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
