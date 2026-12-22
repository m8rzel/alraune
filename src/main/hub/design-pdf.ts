// PDF of a design: a hidden window loads the print page (design-print.ts, one page per board at board size)
// via the artifact protocol and prints it to a file. Individual boards additionally as PNG.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { designPrintBoards } from './design'
import { t } from '@shared/i18n'

export async function exportDesignPdf(artifactId: string, dest: string, version?: number): Promise<string> {
  const { version: v, boards } = designPrintBoards(artifactId, version)
  if (!boards.length) throw new Error(t('The design has no boards'))
  // As large as the largest board: otherwise Chromium does not render wider boards when printing
  const win = new BrowserWindow({
    show: false,
    width: Math.min(8000, Math.max(...boards.map((b) => b.width))),
    height: Math.min(8000, Math.max(...boards.map((b) => b.height))),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true, offscreen: false }
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const ready = new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error(t('The boards did not load in time'))), 30_000)
      win.webContents.on('page-title-updated', (_e, t2) => t2 === '__ls_ready' && resolve())
      win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => isMain && reject(new Error(t('Print page does not load ({reason})', { reason: desc || code }))))
    })
    ready.catch(() => undefined) // do not report a rejection after an abort as unhandled
    // Only load the print page and the boards themselves; never open links
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    await win.loadURL(`${ARTIFACT_SCHEME}://${encodeURIComponent(artifactId)}/@v${v}/?ls-print=1`)
    await ready
    const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true, margins: { top: 0, bottom: 0, left: 0, right: 0 } })
    writeFileSync(dest, pdf)
    return dest
  } finally {
    clearTimeout(timer)
    win.destroy()
  }
}

/**
 * Visible area width×height (CSS px) as PNG at exactly scale-times resolution. The page renders with
 * devicePixelRatio = scale for this; capturePage returns a different size depending on the screen (Retina or not), so it
 * is brought to the target size at the end – that way 1× is always 1× and 2× always 2×, on every device.
 */
export async function capturePng(win: BrowserWindow, width: number, height: number, scale: 1 | 2): Promise<Buffer> {
  win.webContents.enableDeviceEmulation({ screenPosition: 'desktop', screenSize: { width, height }, viewPosition: { x: 0, y: 0 }, deviceScaleFactor: scale, viewSize: { width, height }, scale: 1 })
  await win.webContents.executeJavaScript('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 120))))').catch(() => undefined)
  const img = await win.webContents.capturePage({ x: 0, y: 0, width, height })
  if (img.isEmpty()) throw new Error(t('The page could not be captured'))
  const want = { width: Math.round(width * scale), height: Math.round(height * scale) }
  const got = img.getSize()
  return got.width === want.width && got.height === want.height ? img.toPNG() : img.resize({ ...want, quality: 'best' }).toPNG()
}

/** A board as PNG, at double resolution by default */
export async function exportBoardPng(artifactId: string, boardId: string, dest: string, version?: number, scale: 1 | 2 = 2): Promise<string> {
  const { version: v, boards } = designPrintBoards(artifactId, version)
  const b = boards.find((x) => x.id === boardId)
  if (!b) throw new Error(t('Board “{id}” does not exist', { id: boardId }))
  const width = Math.min(8000, b.width)
  const height = Math.min(8000, b.height)
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width,
    height,
    enableLargerThanScreen: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: true }
  })
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    // Load with a time limit, then wait for fonts and two frames so that content created by scripts is in place too
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(t('The board did not load in time'))), 30_000)))
    try {
      await Promise.race([win.loadURL(`${ARTIFACT_SCHEME}://${encodeURIComponent(artifactId)}/@v${v}/boards/${encodeURIComponent(b.id)}.html`), limit])
      await Promise.race([
        win.webContents.executeJavaScript('document.fonts.ready.then(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(r, 150)))))'),
        limit
      ])
    } finally {
      clearTimeout(timer)
    }
    writeFileSync(dest, await capturePng(win, width, height, scale))
    return dest
  } finally {
    win.destroy()
  }
}
