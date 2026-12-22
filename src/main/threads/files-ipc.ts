// IPC der Ergebnis-Dateien (files.*); Logik und Zugriffsprüfung in ./result-files
import { BrowserWindow, dialog, nativeImage, shell } from 'electron'
import { join } from 'node:path'
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { isLocal } from '@shared/result-files'
import { copyInto, fileInfos, filesInText, filesOfProject, filesOfThread, mayAccess, openTarget, realTarget, textHead, thumbnail } from './result-files'
import { REMOTE_PREVIEW_MAX, ensureLocalCopy, isRemoteUrl, pruneRemoteCache, remoteCachedPath, remoteInfo, remoteTextHead } from './remote-result-files'
import { t } from '@shared/i18n'

/**
 * Ergebnisse von SSH-Zielen (ssh://host/…) werden für die Oberfläche durch ihre lokale Kopie ersetzt; max begrenzt, was
 * dafür von selbst geholt wird (Vorschau) – Öffnen, Zeigen und Sichern holen auch große Dateien.
 */
async function local(path: string, max?: number): Promise<string | null> {
  return isRemoteUrl(path) ? ensureLocalCopy(path, max) : path
}

async function localAll(paths: string[]): Promise<string[]> {
  return (await Promise.all(paths.map((p) => local(p)))).filter((p): p is string => !!p)
}

/** PNG/JPEG für die Vorschau verkleinern, Seitenverhältnis bleibt; kleinere Bilder werden nicht vergrößert */
function shrinkImage(path: string, size: number): Buffer | null {
  const img = nativeImage.createFromPath(path)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  const small = Math.max(width, height) <= size ? img : img.resize(width >= height ? { width: size, quality: 'good' } : { height: size, quality: 'good' })
  return small.toPNG()
}

export function registerFilesIpc(): void {
  // Zwischenspeicher für Dateien von SSH-Zielen kurz nach dem Start aufräumen (Größe, Alter)
  setTimeout(() => pruneRemoteCache(), 30_000).unref?.()
  handle('files.info', (paths, root) => {
    const remote = paths.filter(isRemoteUrl)
    if (!remote.length) return fileInfos(paths, root)
    const near = fileInfos(paths.filter((p) => !isRemoteUrl(p)), root)
    return paths.map((p) => (isRemoteUrl(p) ? remoteInfo(p) : near.shift()!))
  })
  handle('files.thumbnail', async (path, size) => {
    const p = await local(path, REMOTE_PREVIEW_MAX)
    return p && mayAccess(p) ? thumbnail(p, size, shrinkImage) : null
  })
  handle('files.textHead', async (path) => {
    if (isRemoteUrl(path)) {
      const copy = remoteCachedPath(path)
      return copy ? textHead(copy) : remoteTextHead(path)
    }
    return mayAccess(path) ? textHead(path) : null
  })
  handle('files.fetch', async (path) => !!(isRemoteUrl(path) ? await ensureLocalCopy(path) : mayAccess(path)))
  handle('files.reveal', async (path) => {
    const p = await local(path)
    const real = p ? realTarget(p) : null
    if (!real) return false
    shell.showItemInFolder(real)
    return true
  })
  handle('files.open', async (path) => {
    const p = await local(path)
    const real = p ? openTarget(p) : null
    if (!real) return false
    return (await shell.openPath(real)) === ''
  })
  handle('files.saveTo', async (paths) => {
    const win = BrowserWindow.getFocusedWindow()
    const opts: Electron.OpenDialogOptions = { title: t('Save to folder'), buttonLabel: t('Save here'), properties: ['openDirectory', 'createDirectory'] }
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    if (res.canceled || !res.filePaths[0]) return 0
    return copyInto(await localAll(paths), res.filePaths[0]).length
  })
  handle('files.copyToProject', async (paths, projectId) => {
    const p = getRepo().getProject(projectId)
    if (!p?.path || !isLocal(p.location)) throw new Error(t('The project has no folder on this device'))
    return copyInto(await localAll(paths), join(p.path, 'Ergebnisse')).length
  })
  handle('files.ofThread', (threadId) => filesOfThread(threadId))
  handle('files.ofProject', (projectId) => filesOfProject(projectId))
  handle('files.inText', (threadId) => filesInText(threadId))
}
