// Right-click menu for links, images, selected text and input fields: Electron shows none by itself.
// Where the UI has its own right-click menu (sidebar, library, design canvas) it cancels the event and this one stays away.
import { app, clipboard, dialog, Menu, type BrowserWindow, type ContextMenuParams, type MenuItemConstructorOptions } from 'electron'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { t } from '@shared/i18n'
import { openExternal } from './external'

type Params = Pick<ContextMenuParams, 'linkURL' | 'linkText' | 'selectionText' | 'mediaType' | 'srcURL' | 'altText' | 'hasImageContents' | 'isEditable' | 'editFlags' | 'x' | 'y'>

export interface ContextMenuActions {
  open: (url: string) => void
  copyText: (text: string) => void
  copyImageAt: (x: number, y: number) => void
  saveImage: (dataUrl: string, name: string) => void
}

/** Entries for the clicked spot; empty = no menu. */
export function contextMenuItems(p: Params, act: ContextMenuActions): MenuItemConstructorOptions[] {
  const groups: MenuItemConstructorOptions[][] = []
  const selected = !!p.selectionText.trim()

  const link: MenuItemConstructorOptions[] = []
  if (/^https?:/i.test(p.linkURL)) {
    link.push({ label: t('Open link'), click: () => act.open(p.linkURL) }, { label: t('Copy link'), click: () => act.copyText(p.linkURL) })
  } else if (/^mailto:/i.test(p.linkURL)) {
    link.push({ label: t('Copy email address'), click: () => act.copyText(mailAddress(p.linkURL)) })
  }
  // Links within the app (artifacts, threads) have no address to pass on, only their title
  const linkText = p.linkText.trim()
  if (p.linkURL && linkText && linkText !== p.linkURL && !selected) link.push({ label: t('Copy link text'), click: () => act.copyText(linkText) })
  groups.push(link)

  if (p.mediaType === 'image' && p.hasImageContents) {
    groups.push([
      { label: t('Copy image'), click: () => act.copyImageAt(p.x, p.y) },
      // Files in the chat have their own menu with the original (threads/file-menu.ts); here the image is what the window has
      ...(p.srcURL.startsWith('data:image/') ? [{ label: t('Save image as…'), click: () => act.saveImage(p.srcURL, p.altText) }] : [])
    ])
  }

  if (p.isEditable) {
    groups.push(
      [
        { label: t('Cut'), role: 'cut', enabled: p.editFlags.canCut },
        { label: t('Copy'), role: 'copy', enabled: p.editFlags.canCopy },
        { label: t('Paste'), role: 'paste', enabled: p.editFlags.canPaste }
      ],
      [{ label: t('Select all'), role: 'selectAll', enabled: p.editFlags.canSelectAll }]
    )
  } else if (selected) {
    groups.push([{ label: t('Copy'), role: 'copy', enabled: p.editFlags.canCopy }])
  }

  return groups.filter((g) => g.length).flatMap((g, i) => (i ? [{ type: 'separator' as const }, ...g] : g))
}

function mailAddress(url: string): string {
  const raw = url.slice('mailto:'.length).split('?', 1)[0]
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/** Bytes and file name of an image given as a data URL; null = not an image */
export function imageFromDataUrl(dataUrl: string, name: string): { name: string; bytes: Buffer } | null {
  const m = /^data:image\/([a-z0-9.+-]+)((?:;[^,;]*)*),/i.exec(dataUrl)
  if (!m) return null
  const type = m[1].toLowerCase()
  const ext = type === 'jpeg' ? 'jpg' : type === 'svg+xml' ? 'svg' : type
  const data = dataUrl.slice(m[0].length)
  const stem = name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\u0000-\u001f/\\:*?"<>|]/g, ' ').trim().replace(/^\.+/, '').slice(0, 80)
  return { name: `${stem || t('Image')}.${ext}`, bytes: /;base64$/i.test(m[2]) ? Buffer.from(data, 'base64') : Buffer.from(decodeURIComponent(data)) }
}

async function saveImage(win: BrowserWindow, dataUrl: string, name: string): Promise<void> {
  const img = imageFromDataUrl(dataUrl, name)
  if (!img) return
  const res = await dialog.showSaveDialog(win, { defaultPath: join(app.getPath('downloads'), img.name) })
  if (!res.canceled && res.filePath) await writeFile(res.filePath, img.bytes)
}

export function installContextMenu(win: BrowserWindow): void {
  const wc = win.webContents
  wc.on('context-menu', (_e, p) => {
    const items = contextMenuItems(p, {
      open: (url) => void openExternal(url),
      copyText: (text) => clipboard.writeText(text),
      copyImageAt: (x, y) => wc.copyImageAt(x, y),
      saveImage: (dataUrl, name) => void saveImage(win, dataUrl, name).catch((err: Error) => dialog.showErrorBox(t('The file could not be saved'), err.message))
    })
    if (items.length) Menu.buildFromTemplate(items).popup({ window: win })
  })
}
