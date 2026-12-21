// Echte Miniaturen für jedes Artefakt – eine Quelle für Bibliothek, Chat-Karte, Threads-Panel und Tabs.
// HTML und Designs (erstes Board) laufen in einem unsichtbaren Fenster (Sandbox, ohne Preload, ohne Navigation) und
// darin in einem <iframe sandbox="allow-scripts">: undurchsichtiger Ursprung, keine Dialoge, keine Rechte-Anfragen;
// Netz sperrt die CSP des Artefakt-Schemas. Markdown und Code setzt die App selbst als HTML ohne Skripte. Dateien wie PDF,
// Tabellen oder Code rendert die Schnellansicht von macOS (qlmanage). Ergebnis: PNG je Artefakt und Version im
// Ordner thumbs, erzeugt beim ersten Anzeigen, eins nach dem anderen im Hintergrund.
import { whiteboardHtml } from '@shared/whiteboard'
import { BrowserWindow, nativeImage } from 'electron'
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ARTIFACT_SCHEME } from '../artifact-protocol'
import { t } from '@shared/i18n'
import { getRepo } from '../context'
import { changedBoard, readDesign } from './design'
import { designDirOf, readArtifactText } from './library'
import { artifactFilePath, artifactThumbnail, thumbnailCachePath } from './library-browse'

const WIDTH = 640
/** Gescheitert (Schlüssel → Zeitpunkt): erst nach 5 Minuten neuer Versuch, nicht bis zum Neustart gesperrt. */
const failed = new Map<string, number>()
const RETRY_MS = 5 * 60_000
const inflight = new Map<string, Promise<string | null>>()
let chain: Promise<unknown> = Promise.resolve()

const dataUrl = (file: string) => `data:image/png;base64,${readFileSync(file).toString('base64')}`

/** Miniatur als data-URL; null = keine (Link, gelöscht, Rendern gescheitert) → die Oberfläche zeigt das Symbol der Art. */
export function renderedThumbnail(id: string, version?: number, changed = false): Promise<string | null> {
  const cur = getRepo().getArtifact(id)
  if (!cur || cur.kind === 'link') return Promise.resolve(null)
  // Ältere Version: nur, wo sie sich aus dem Versionsordner rendern lässt (HTML, Markdown, Design)
  const old = version !== undefined && Number.isInteger(version) && version >= 1 && version < cur.version
  if (old && cur.kind !== 'html' && cur.kind !== 'markdown' && !designDirOf(cur.kind, cur.path)) return Promise.resolve(null)
  const a = old ? { ...cur, version: version! } : cur
  if (a.kind === 'image') {
    try {
      return Promise.resolve(artifactThumbnail(id))
    } catch {
      return Promise.resolve(null)
    }
  }
  // Geändertes Board gibt es nur bei Designs; sonst dieselbe Miniatur wie immer
  const focus = changed && !!designDirOf(cur.kind, cur.path)
  const dest = thumbnailCachePath(a.id, a.version, focus)
  if (existsSync(dest)) return Promise.resolve(dataUrl(dest))
  const key = `${a.id}-v${a.version}${focus ? '-changed' : ''}`
  const failedAt = failed.get(key)
  if (failedAt && Date.now() - failedAt < RETRY_MS) return Promise.resolve(null)
  const running = inflight.get(key)
  if (running) return running
  // Eins nach dem anderen: Fenster sind teuer, die Oberfläche soll nicht stocken
  const job = chain
    .catch(() => undefined)
    .then(() => renderTo(a.id, a.version, a.kind, a.path, dest, focus))
    .then((ok) => (ok && existsSync(dest) ? dataUrl(dest) : (failed.set(key, Date.now()), null)))
    .catch((err) => {
      console.warn('[thumbs]', a.id, err instanceof Error ? err.message : err)
      failed.set(key, Date.now())
      return null
    })
    .finally(() => inflight.delete(key))
  chain = job
  inflight.set(key, job)
  return job
}

async function renderTo(id: string, version: number, kind: string, path: string, dest: string, focus = false): Promise<boolean> {
  mkdirSync(dirname(dest), { recursive: true })
  if (designDirOf(kind as never, path)) {
    const v = readDesign(id, version)
    // Versionsliste: das Board, das sich in dieser Version geändert hat – sonst sähen alle gleich aus (Titelboard)
    let changed: string | null = null
    try {
      changed = focus ? changedBoard(id, version) : null
    } catch {
      changed = null
    }
    // Whiteboard: keine Boards – die statische Ansicht aller Elemente (SVG, ohne Skripte)
    if (v.manifest.mode === 'whiteboard' || !v.manifest.boards.length) {
      if (!v.manifest.notes?.length) return false
      return capture(`data:text/html;charset=utf-8,${encodeURIComponent(whiteboardHtml(v.title, v.manifest.notes))}`, 1280, 860, dest, false)
    }
    const b = v.manifest.boards.find((x) => x.id === changed) ?? v.manifest.boards.find((x) => x.cover) ?? v.manifest.boards[0]
    if (!b) return false
    const w = Math.min(2400, b.width || 1440)
    const h = Math.min(2400, b.height || 1024)
    return capture(framed(`${ARTIFACT_SCHEME}://${encodeURIComponent(id)}/@v${version}/boards/${encodeURIComponent(b.id)}.html`), w, h, dest, true)
  }
  if (kind === 'html') return capture(framed(`${ARTIFACT_SCHEME}://${encodeURIComponent(id)}/@v${version}/`), 1280, 860, dest, true)
  if (kind === 'markdown') {
    const t = readArtifactText(id, version)
    const html = t.format === 'markdown' ? markdownPage(t.text) : null
    if (html) return capture(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`, 1000, 680, dest, false)
    return capture(framed(`${ARTIFACT_SCHEME}://${encodeURIComponent(id)}/@v${version}/`), 1000, 680, dest, true)
  }
  const file = artifactFilePath(id)
  if (!file) return false
  // Code und Text: Ausschnitt selbst setzen (die Schnellansicht hält z. B. .ts für ein Video)
  if (CODE_EXT.test(file) && statSync(file).size <= 512 * 1024) {
    const head = readFileSync(file, 'utf8').split('\n').slice(0, 40).join('\n')
    return capture(`data:text/html;charset=utf-8,${encodeURIComponent(codePage(head))}`, 1000, 680, dest, false)
  }
  // Übrige Dateien (PDF, Tabellen, Office, …): Schnellansicht von macOS
  return quickLook(file, dest)
}

/**
 * Hülle um eine Artefakt-Seite: Die Seite läuft in einem iframe mit sandbox="allow-scripts" (ohne allow-same-origin,
 * ohne allow-modals/popups/forms) – Skripte dürfen zeichnen, sonst nichts. Sobald sie geladen hat und kurz gewartet
 * wurde, setzt die Hülle ihren Titel auf „__ready“.
 */
export function framed(src: string, settleMs = 600): string {
  const html = `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; frame-src ${ARTIFACT_SCHEME}:; script-src 'unsafe-inline'; style-src 'unsafe-inline'">
<style>html,body{margin:0;height:100%;overflow:hidden;background:#fff}iframe{border:0;width:100%;height:100%;display:block}</style></head>
<body><iframe sandbox="allow-scripts" src="${src.replace(/"/g, '%22')}"></iframe>
<script>document.querySelector('iframe').addEventListener('load', () => setTimeout(() => { document.title = '__ready' }, ${settleMs}))</script></body></html>`
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`
}

async function capture(url: string, width: number, height: number, dest: string, javascript: boolean): Promise<boolean> {
  const win = new BrowserWindow({
    show: false,
    useContentSize: true,
    width,
    height,
    enableLargerThanScreen: true,
    paintWhenInitiallyHidden: true,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, javascript, webSecurity: true, spellcheck: false }
  })
  try {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    win.webContents.on('will-navigate', (e) => e.preventDefault())
    win.webContents.setAudioMuted(true)
    let timer: ReturnType<typeof setTimeout> | undefined
    const limit = new Promise<never>((_r, reject) => (timer = setTimeout(() => reject(new Error(t('Preview does not load in time'))), 15_000)))
    try {
      // Hülle: warten, bis die Seite im iframe geladen hat (Titel „__ready“); sonst wäre das Bild leer
      const ready = javascript
        ? new Promise<void>((resolve) => win.webContents.on('page-title-updated', (_e, t) => t === '__ready' && resolve()))
        : null
      const loading = win.loadURL(url)
      loading.catch(() => undefined) // nach Zeitablauf lehnt es beim Zerstören noch ab
      await Promise.race([loading, limit])
      if (ready) await Promise.race([ready, limit])
      else await Promise.race([new Promise((r) => setTimeout(r, 400)), limit])
    } finally {
      clearTimeout(timer)
    }
    const img = await win.webContents.capturePage({ x: 0, y: 0, width, height })
    if (img.isEmpty()) return false
    const out = img.getSize().width > WIDTH ? img.resize({ width: WIDTH, quality: 'good' }) : img
    writeFileSync(dest, out.toPNG())
    return true
  } finally {
    win.destroy()
  }
}

/** Schnellansicht (qlmanage) für Dateien; läuft lokal, ohne Netz und ohne Dialog. */
function quickLook(file: string, dest: string): Promise<boolean> {
  if (process.platform !== 'darwin') return Promise.resolve(false)
  const dir = mkdtempSync(join(tmpdir(), 'leitstand-thumb-'))
  return new Promise<boolean>((resolve) => {
    execFile('/usr/bin/qlmanage', ['-t', '-s', String(WIDTH), '-o', dir, file], { timeout: 8_000 }, () => {
      try {
        const png = readdirSync(dir).find((f) => f.endsWith('.png'))
        if (!png) return resolve(false)
        const img = nativeImage.createFromPath(join(dir, png))
        if (img.isEmpty()) return resolve(false)
        writeFileSync(dest, img.toPNG())
        resolve(true)
      } catch {
        resolve(false)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  })
}

const CODE_EXT = /\.(ts|tsx|js|jsx|mjs|cjs|py|rb|go|rs|java|kt|swift|c|h|cpp|cs|php|sh|zsh|sql|json|ya?ml|toml|xml|css|scss|txt|log|ini|env\.example)$/i

function codePage(text: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0;padding:36px 44px;background:#fff;color:#1d1d21}pre{margin:0;font:17px/1.55 ui-monospace,Menlo,monospace;white-space:pre-wrap;word-break:break-word}</style></head><body><pre>${esc(text)}</pre></body></html>`
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/** Anfang einer Markdown-Seite als schlichtes HTML (nur Vorschau: Überschriften, Listen, Absätze, Hervorhebung). */
export function markdownPage(md: string): string {
  const inline = (s: string) =>
    esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>')
      .replace(/(^|\W)\*([^*]+)\*/g, '$1<i>$2</i>')
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  const out: string[] = []
  let list = false
  let code = false
  for (const raw of md.split('\n').slice(0, 80)) {
    const line = raw.replace(/\s+$/, '')
    if (/^```/.test(line)) {
      if (list) (out.push('</ul>'), (list = false))
      out.push(code ? '</pre>' : '<pre>')
      code = !code
      continue
    }
    if (code) {
      out.push(esc(line))
      continue
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line)
    const li = /^\s*(?:[-*+]|\d+\.)\s+(.*)$/.exec(line)
    if (li) {
      if (!list) (out.push('<ul>'), (list = true))
      out.push(`<li>${inline(li[1])}</li>`)
      continue
    }
    if (list) (out.push('</ul>'), (list = false))
    if (h) out.push(`<h${Math.min(3, h[1].length)}>${inline(h[2])}</h${Math.min(3, h[1].length)}>`)
    else if (line.trim()) out.push(`<p>${inline(line)}</p>`)
  }
  if (list) out.push('</ul>')
  if (code) out.push('</pre>')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>body{margin:0;padding:44px 56px;font:17px/1.6 -apple-system,'Inter',sans-serif;color:#1d1d21;background:#fff}
h1{font-size:34px;line-height:1.2;margin:0 0 18px}h2{font-size:25px;margin:26px 0 10px}h3{font-size:20px;margin:22px 0 8px}
p{margin:0 0 12px}ul{margin:0 0 12px;padding-left:24px}code,pre{font:14px/1.5 ui-monospace,Menlo,monospace;background:#f3f3f5;border-radius:4px}
code{padding:1px 4px}pre{padding:12px 14px;white-space:pre-wrap}</style></head><body>${out.join('\n')}</body></html>`
}
