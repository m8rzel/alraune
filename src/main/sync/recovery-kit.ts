// Wiederherstellungs-Kit als A4-PDF: die 24 Wörter, wofür sie gut sind und was ohne sie passiert.
// Die Seite entsteht nur im Speicher (verstecktes Fenster, kein Netz) und wird direkt in die gewählte Datei gedruckt.
import { BrowserWindow } from 'electron'
import { chmodSync, writeFileSync } from 'node:fs'
import { PRODUCT_NAME } from '@shared/brand'

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

export function recoveryKitHtml(words: string[], email: string, server: string, date = new Date()): string {
  const cells = words.map((w, i) => `<div class="w"><span>${i + 1}</span>${esc(w)}</div>`).join('')
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>Wiederherstellungs-Kit</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
@page { size: A4; margin: 18mm }
body { font: 11pt -apple-system, system-ui, sans-serif; color: #1a1a1a }
h1 { font-size: 20pt; margin: 0 0 4mm }
.meta { color: #555; margin-bottom: 8mm }
.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm 6mm; padding: 6mm; border: 1.5pt solid #1a1a1a; border-radius: 3mm }
.w { font: 13pt ui-monospace, Menlo, monospace; padding: 1.5mm 0; border-bottom: .5pt solid #ccc }
.w span { display: inline-block; width: 8mm; color: #888; font-size: 10pt }
h2 { font-size: 12pt; margin: 9mm 0 2mm }
p, li { line-height: 1.45 }
.warn { background: #fff4e5; border-left: 3pt solid #d9822b; padding: 3mm 4mm; margin-top: 6mm }
</style></head><body>
<h1>${esc(PRODUCT_NAME)} – Wiederherstellungs-Kit</h1>
<div class="meta">Konto: ${esc(email)} · Server: ${esc(server)} · erstellt am ${date.toLocaleDateString('de-DE')}</div>
<div class="grid">${cells}</div>
<h2>Wofür?</h2>
<p>Mit diesen 24 Wörtern richtest du deinen Schlüssel auf einem neuen Gerät ein, wenn kein anderes Gerät mehr da ist.
Alles, was du teilst oder abgleichst, ist mit diesem Schlüssel verschlossen – auch der Server kann es nicht lesen.</p>
<h2>So bewahrst du es auf</h2>
<ul><li>Ausdrucken und an einem sicheren Ort ablegen, z. B. bei wichtigen Unterlagen.</li>
<li>Nicht fotografieren, nicht per E-Mail oder Chat verschicken.</li>
<li>Wer die Wörter hat, kann deine geteilten Daten lesen.</li></ul>
<div class="warn"><strong>Ohne diese Wörter und ohne ein eingerichtetes Gerät sind deine privaten Daten auf dem Server verloren.</strong>
Niemand kann sie wiederherstellen – auch wir nicht. Daten auf deinen Geräten selbst bleiben davon unberührt.</div>
</body></html>`
}

export async function printRecoveryKit(html: string, dest: string): Promise<void> {
  const win = new BrowserWindow({ show: false, width: 800, height: 1100, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } })
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    const pdf = await win.webContents.printToPDF({ printBackground: true, preferCSSPageSize: true })
    writeFileSync(dest, pdf, { mode: 0o600 })
    // Überschriebene Datei behält sonst ihre alten Rechte
    chmodSync(dest, 0o600)
  } finally {
    win.destroy()
  }
}
