// Wiederherstellungs-Kits als A4-PDF: die 24 Wörter, wofür sie gut sind und was ohne sie passiert.
// Für den eigenen Schlüssel, die Notfall-Wörter einer Organisation und je einen von drei Teilen davon.
// Die Seite entsteht nur im Speicher (verstecktes Fenster, kein Netz, kein Skript) und wird direkt in die Datei gedruckt,
// die der Nutzer im Speichern-Dialog wählt. Kein QR-Code und keine weiteren Server-Daten außer der Adresse als Hinweis.
import { BrowserWindow, dialog } from 'electron'
import { chmodSync, writeFileSync } from 'node:fs'
import { PRODUCT_NAME } from '@shared/brand'
import { getLocale, localeTag, t } from '@shared/i18n'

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
  return `<!DOCTYPE html><html lang="${getLocale()}"><head><meta charset="utf-8"><title>${esc(k.title)}</title>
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
<h2>${esc(t('What is it for?'))}</h2>
<p>${esc(k.why)}</p>
<h2>${esc(t('How to keep it safe'))}</h2>
<ul>${k.keep.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
<div class="warn"><strong>${esc(k.warn)}</strong></div>
</body></html>`
}

function keep(): string[] {
  return [
    t('Print it and keep it in a safe place, e.g. with your important documents.'),
    t("Don't photograph it, and don't send it by email or chat."),
    t('Delete the PDF file after printing.')
  ]
}

export function recoveryKitHtml(words: string[], email: string, server: string, date = new Date()): string {
  return kitHtml({
    title: t('{product} – Recovery kit', { product: PRODUCT_NAME }),
    meta: t('Account: {email} · Server: {server} · created on {date}', { email, server, date: date.toLocaleDateString(localeTag()) }),
    words,
    why: t('Use these 24 words to set up your key on a new device when no other device is left: Settings → Storage & key → Sign in → “I no longer have an old device”. Everything you share or sync is locked with this key – not even the server can read it.'),
    keep: [...keep(), t('Anyone who has the words can read your shared data.')],
    warn: t('Without these words and without a set-up device, your private data on the server is lost. Nobody can recover it – not even us. Data on your devices themselves is not affected.')
  })
}

/** Notfall-Wörter einer Organisation; mit `part` einer von `of` Teilen (Kennziffer gehört dazu) */
export function orgKitHtml(orgName: string, words: string[], part: { number: number; of: number; needed: number; tag: number } | null, date = new Date()): string {
  const day = date.toLocaleDateString(localeTag())
  if (!part)
    return kitHtml({
      title: t('{product} – Emergency access', { product: PRODUCT_NAME }),
      meta: t('Organization: {name} · created on {date}', { name: orgName, date: day }),
      words,
      why: t("These 24 words are the organization's emergency access in case all admin devices are lost. They are a master key for all of the organization's projects."),
      keep: [...keep(), t("Keep it separate from the admins' devices, e.g. in a safe.")],
      warn: t("Anyone who has these words can access all of the organization's projects. If the emergency access is set up again, they are no longer valid – then destroy this sheet.")
    })
  return kitHtml({
    title: t('{product} – Emergency access, part {number} of {of}', { product: PRODUCT_NAME, number: part.number, of: part.of }),
    meta: t('Organization: {name} · created on {date}', { name: orgName, date: day }),
    badge: t('Code number {tag} · Part {number} of {of}', { tag: part.tag, number: part.number, of: part.of }),
    words,
    why: t("The organization's emergency access is split into {of} parts. Any {needed} parts are enough to restore it: Settings → Organization → Emergency access → “Restore from parts”, then enter the code number and the words. A single part on its own reveals nothing.", { of: part.of, needed: part.needed }),
    keep: [...keep(), t('Each part belongs to a different person. Never keep two parts together.')],
    warn: t('The code number belongs to the words – without it the part is worthless. If the emergency access is set up again, all parts are no longer valid.')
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
