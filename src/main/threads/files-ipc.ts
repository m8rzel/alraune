// IPC der Ergebnis-Dateien (files.*); Logik und Zugriffsprüfung in ./result-files
import { BrowserWindow, dialog, shell } from 'electron'
import { join } from 'node:path'
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { isLocal } from '@shared/result-files'
import { copyInto, fileInfos, filesInText, filesOfProject, filesOfThread, mayAccess, openTarget, realTarget, textHead, thumbnail } from './result-files'

export function registerFilesIpc(): void {
  handle('files.info', (paths, root) => fileInfos(paths, root))
  handle('files.thumbnail', (path, size) => (mayAccess(path) ? thumbnail(path, size) : null))
  handle('files.textHead', (path) => (mayAccess(path) ? textHead(path) : null))
  handle('files.reveal', (path) => {
    const real = realTarget(path)
    if (!real) return false
    shell.showItemInFolder(real)
    return true
  })
  handle('files.open', async (path) => {
    const real = openTarget(path)
    if (!real) return false
    return (await shell.openPath(real)) === ''
  })
  handle('files.saveTo', async (paths) => {
    const win = BrowserWindow.getFocusedWindow()
    const opts: Electron.OpenDialogOptions = { title: 'In Ordner sichern', buttonLabel: 'Hier sichern', properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return 0
    return copyInto(paths, res.filePaths[0]).length
  })
  handle('files.copyToProject', (paths, projectId) => {
    const p = getRepo().getProject(projectId)
    if (!p?.path || !isLocal(p.location)) throw new Error('Das Projekt hat keinen Ordner auf diesem Gerät')
    return copyInto(paths, join(p.path, 'Ergebnisse')).length
  })
  handle('files.ofThread', (threadId) => filesOfThread(threadId))
  handle('files.ofProject', (projectId) => filesOfProject(projectId))
  handle('files.inText', (threadId) => filesInText(threadId))
}
