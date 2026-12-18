// Wiederherstellungs-Kits als A4-PDF: die 24 Wörter, wofür sie gut sind und was ohne sie passiert.
// Für den eigenen Schlüssel, die Notfall-Wörter einer Organisation und je einen von drei Teilen davon.
// Die Seite entsteht nur im Speicher (verstecktes Fenster, kein Netz, kein Skript) und wird direkt in die Datei gedruckt,
// die der Nutzer im Speichern-Dialog wählt. Kein QR-Code und keine weiteren Server-Daten außer der Adresse als Hinweis.
import { BrowserWindow, dialog } from 'electron'
import { chmodSync, writeFileSync } from 'node:fs'
import { PRODUCT_NAME } from '@shared/brand'

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

interface KitContent {
  title: string
  meta: string
  words: string[]
  /** Hervorgehobene Zeile über den Wörtern (z. B. Kennziffer eines Teils) */
  badge?: string
  why: string
  keep: string[]
  warn: string
}

function kitHtml(k: KitContent): string {
  const cells = k.words.map((w, i) => `<div class="w"><span>${i + 1}</span>${esc(w)}</div>`).join('')
  return `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8"><title>${esc(k.title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
@page { size: A4; margin: 18mm }
body { font: 11pt -apple-system, system-ui, sans-serif; color: #1a1a1a }
h1 { font-size: 20pt; margin: 0 0 4mm }
.meta { color: #555; margin-bottom: 8mm }
.badge { font-size: 13pt; margin: 0 0 4mm; padding: 2mm 4mm; border: 1pt solid #1a1a1a; border-radius: 2mm; display: inline-block }
.grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 3mm 6mm; padding: 6mm; border: 1.5pt solid #1a1a1a; border-radius: 3mm }
.w { font: 13pt ui-monospace, Menlo, monospace; padding: 1.5mm 0; border-bottom: .5pt solid #ccc }
.w span { display: inline-block; width: 8mm; color: #888; font-size: 10pt }
h2 { font-size: 12pt; margin: 9mm 0 2mm }
p, li { line-height: 1.45 }
.warn { background: #fff4e5; border-left: 3pt solid #d9822b; padding: 3mm 4mm; margin-top: 6mm }
</style></head><body>
<h1>${esc(k.title)}</h1>
<div class="meta">${esc(k.meta)}</div>
${k.badge ? `<div class="badge">${esc(k.badge)}</div>` : ''}
<div class="grid">${cells}</div>
<h2>Wofür?</h2>
<p>${esc(k.why)}</p>
<h2>So bewahrst du es auf</h2>
<ul>${k.keep.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
<div class="warn"><strong>${esc(k.warn)}</strong></div>
</body></html>`
}

const KEEP = ['Ausdrucken und an einem sicheren Ort ablegen, z. B. bei wichtigen Unterlagen.', 'Nicht fotografieren, nicht per E-Mail oder Chat verschicken.', 'Die PDF-Datei nach dem Ausdrucken löschen.']

export function recoveryKitHtml(words: string[], email: string, server: string, date = new Date()): string {
  return kitHtml({
    title: `${PRODUCT_NAME} – Wiederherstellungs-Kit`,
    meta: `Konto: ${email} · Server: ${server} · erstellt am ${date.toLocaleDateString('de-DE')}`,
    words,
    why: `Mit diesen 24 Wörtern richtest du deinen Schlüssel auf einem neuen Gerät ein, wenn kein anderes Gerät mehr da ist: Einstellungen → Speicherort & Schlüssel → anmelden → „Ich habe kein altes Gerät mehr“. Alles, was du teilst oder abgleichst, ist mit diesem Schlüssel verschlossen – auch der Server kann es nicht lesen.`,
    keep: [...KEEP, 'Wer die Wörter hat, kann deine geteilten Daten lesen.'],
    warn: 'Ohne diese Wörter und ohne ein eingerichtetes Gerät sind deine privaten Daten auf dem Server verloren. Niemand kann sie wiederherstellen – auch wir nicht. Daten auf deinen Geräten selbst bleiben davon unberührt.'
  })
}

/** Notfall-Wörter einer Organisation; mit `part` einer von `of` Teilen (Kennziffer gehört dazu) */
export function orgKitHtml(orgName: string, words: string[], part: { number: number; of: number; needed: number; tag: number } | null, date = new Date()): string {
  const day = date.toLocaleDateString('de-DE')
  if (!part)
    return kitHtml({
      title: `${PRODUCT_NAME} – Notfall-Zugang`,
      meta: `Organisation: ${orgName} · erstellt am ${day}`,
      words,
      why: 'Diese 24 Wörter sind der Notfall-Zugang der Organisation, falls alle Admin-Geräte verloren gehen. Sie sind ein Generalschlüssel für alle Projekte der Organisation.',
      keep: [...KEEP, 'Getrennt von den Geräten der Admins verwahren, z. B. im Tresor.'],
      warn: 'Wer diese Wörter hat, kommt an alle Projekte der Organisation. Wird der Notfall-Zugang neu eingerichtet, gelten sie nicht mehr – dann dieses Blatt vernichten.'
    })
  return kitHtml({
    title: `${PRODUCT_NAME} – Notfall-Zugang, Teil ${part.number} von ${part.of}`,
    meta: `Organisation: ${orgName} · erstellt am ${day}`,
    badge: `Kennziffer ${part.tag} · Teil ${part.number} von ${part.of}`,
    words,
    why: `Der Notfall-Zugang der Organisation ist in ${part.of} Teile aufgeteilt. ${part.needed} beliebige Teile genügen, um ihn wiederherzustellen: Einstellungen → Organisation → Notfall-Zugang → „Aus Teilen wiederherstellen“, dort Kennziffer und Wörter eintragen. Ein einzelner Teil allein verrät nichts.`,
    keep: [...KEEP, 'Jeder Teil gehört zu einer anderen Person. Nie zwei Teile zusammen aufbewahren.'],
    warn: `Die Kennziffer gehört zu den Wörtern – ohne sie ist der Teil wertlos. Wird der Notfall-Zugang neu eingerichtet, gelten alle Teile nicht mehr.`
  })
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

/** Speichern-Dialog, dann drucken. false, wenn abgebrochen. Gespeichert wird nur, was der Nutzer im Dialog wählt. */
export async function saveKitPdf(html: string, title: string, defaultName: string): Promise<boolean> {
  const win = BrowserWindow.getFocusedWindow()
  const opts = { title, defaultPath: defaultName, filters: [{ name: 'PDF', extensions: ['pdf'] }] }
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts)
  if (r.canceled || !r.filePath) return false
  await printRecoveryKit(html, r.filePath)
  return true
}
