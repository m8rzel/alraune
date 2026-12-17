// PDF eines Designs: ein verstecktes Fenster lädt die Druckseite (design-print.ts, je Board eine Seite in Boardgröße)
// über das Artefakt-Protokoll und druckt sie in eine Datei.
import { BrowserWindow } from 'electron'
import { writeFileSync } from 'node:fs'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { designPrintBoards } from './design'

export async function exportDesignPdf(artifactId: string, dest: string, version?: number): Promise<string> {
  const { version: v, boards } = designPrintBoards(artifactId, version)
  if (!boards.length) throw new Error('Das Design hat keine Boards')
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
      timer = setTimeout(() => reject(new Error('Die Boards haben nicht rechtzeitig geladen')), 30_000)
      win.webContents.on('page-title-updated', (_e, t2) => t2 === '__ls_ready' && resolve())
      win.webContents.on('did-fail-load', (_e, code, desc, _url, isMain) => isMain && reject(new Error(`Druckseite lädt nicht (${desc || code})`)))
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
