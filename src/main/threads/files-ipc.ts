// IPC for result files (files.*); logic and access checks in ./result-files
import { app, BrowserWindow, clipboard, ClipboardItem, dialog, Menu, nativeImage, shell } from 'electron'
import { copyFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { getRepo } from '../context'
import { handle, handleWithSender } from '../ipc/handle'
import { isLocal, kindOf } from '@shared/result-files'
import { fileMenuItems } from './file-menu'
import { copyInto, fileInfos, filesInText, filesOfProject, filesOfThread, mayAccess, openTarget, realTarget, textHead, thumbnail } from './result-files'
import { REMOTE_PREVIEW_MAX, ensureLocalCopy, isRemoteUrl, pruneRemoteCache, remoteCachedPath, remoteInfo, remoteTextHead } from './remote-result-files'
import { t } from '@shared/i18n'

/**
 * Results from SSH targets (ssh://host/…) are replaced by their local copy for the UI; max limits what
 * is fetched automatically for that (preview) – open, reveal and save also fetch large files.
 */
async function local(path: string, max?: number): Promise<string | null> {
  return isRemoteUrl(path) ? ensureLocalCopy(path, max) : path
}

async function localAll(paths: string[]): Promise<string[]> {
  return (await Promise.all(paths.map((p) => local(p)))).filter((p): p is string => !!p)
}

/** Shrink PNG/JPEG for the preview, aspect ratio is kept; smaller images are not enlarged */
function shrinkImage(path: string, size: number): Buffer | null {
  const img = nativeImage.createFromPath(path)
  if (img.isEmpty()) return null
  const { width, height } = img.getSize()
  const small = Math.max(width, height) <= size ? img : img.resize(width >= height ? { width: size, quality: 'good' } : { height: size, quality: 'good' })
  return small.toPNG()
}

async function saveAs(win: BrowserWindow, file: string): Promise<void> {
  const res = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), basename(file)) })
  if (!res.canceled && res.filePath && res.filePath !== file) await copyFile(file, res.filePath)
}

export function registerFilesIpc(): void {
  // Clean up the cache for files from SSH targets shortly after startup (size, age)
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
  handleWithSender('files.menu', async (sender, path, x, y) => {
    const win = sender && BrowserWindow.fromWebContents(sender)
    const p = await local(path)
    const real = p ? realTarget(p) : null
    if (!win || !real) return false
    const items = fileMenuItems({ path: real, kind: kindOf(real) }, process.platform, {
      copyImage: () => {
        // The full image; formats Electron cannot read are copied the way the window shows them
        const img = nativeImage.createFromPath(real)
        if (img.isEmpty()) sender.copyImageAt(Math.round(x), Math.round(y))
        else void clipboard.write([new ClipboardItem({ 'image/png': new Blob([new Uint8Array(img.toPNG())], { type: 'image/png' }) })]).catch((err) => console.error('[files] Image not copied:', err))
      },
      save: () => void saveAs(win, real).catch((err: Error) => dialog.showErrorBox(t('The file could not be saved'), err.message)),
      reveal: () => shell.showItemInFolder(real)
    })
    Menu.buildFromTemplate(items).popup({ window: win })
    return true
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
