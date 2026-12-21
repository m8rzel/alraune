// PDF eines Designs: ein verstecktes Fenster lädt die Druckseite (design-print.ts, je Board eine Seite in Boardgröße)
// über das Artefakt-Protokoll und druckt sie in eine Datei. Einzelne Boards zusätzlich als PNG.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { designPrintBoards } from './design'
import { t } from '@shared/i18n'

export async function exportDesignPdf(artifactId: string, dest: string, version?: number): Promise<string> {
  const { version: v, boards } = designPrintBoards(artifactId, version)
  if (!boards.length) throw new Error(t('The design has no boards'))
  // So groß wie das größte Board: sonst rendert Chromium breitere Boards beim Drucken nicht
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
    ready.catch(() => undefined) // Ablehnung nach Abbruch nicht als unbehandelt melden
    // Nur die Druckseite und die Boards selbst laden; Links nie öffnen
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
 * Sichtbaren Bereich width×height (CSS-px) als PNG in genau scale-facher Auflösung. Die Seite rendert dafür mit
 * devicePixelRatio = scale; capturePage liefert je nach Bildschirm (Retina oder nicht) eine andere Größe, deshalb wird
 * am Ende auf die Zielgröße gebracht – so ist 1× immer 1× und 2× immer 2×, auf jedem Gerät.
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

/** Ein Board als PNG, standardmäßig in doppelter Auflösung */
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
    // Laden mit Zeitlimit, dann Schriften und zwei Frames abwarten, damit auch per Skript erzeugte Inhalte stehen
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
