// Lokale Verweise in Artefakt- und Board-HTML einbetten. Artefakte laufen ohne Zugriff auf den Arbeitsordner: ein
// <link href="dyno.css"> oder <img src="logo.svg"> zeigt dort ins Leere, die Seite erscheint ungestylt (SVG-Symbole
// ohne Größe füllen dann das ganze Board). Deshalb holt Alraune solche Dateien beim Speichern in das HTML hinein:
// Stylesheets als <style>, Skripte als <script>, Bilder/Schriften (auch url() in CSS) als data:-URL.
// Nur Dateien mit Asset-Endung, keine versteckten Pfade, mit Größengrenzen. Was nicht klappt, bleibt stehen und wird gemeldet.
import { readFileSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, extname, isAbsolute, resolve, sep } from 'node:path'

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm'
}
const CSS_EXT = new Set(['.css'])
const JS_EXT = new Set(['.js', '.mjs'])

/** Größe je Datei und je Dokument, damit kein Video oder Ordner-Dump im Artefakt landet */
const MAX_FILE = 5 * 1024 * 1024
const MAX_TOTAL = 20 * 1024 * 1024

export interface InlineResult {
  html: string
  /** Eingebettete Dateien (absolut) */
  inlined: string[]
  /** Lokale Verweise, die nicht eingebettet werden konnten (wie im HTML geschrieben) */
  missing: string[]
}

/** Verweist die Angabe auf eine lokale Datei (kein http, data, blob, #, mailto, //, Board-Link)? */
export function isLocalRef(ref: string): boolean {
  const r = ref.trim()
  if (!r || r.startsWith('#') || r.startsWith('//')) return false
  if (/^[a-z][a-z0-9+.-]*:/i.test(r) && !r.toLowerCase().startsWith('file:')) return false
  return true
}

function stripQuery(ref: string): string {
  return ref.replace(/[?#].*$/, '')
}

function toPath(ref: string, base: string | null): string | null {
  let r = stripQuery(ref.trim())
  if (r.toLowerCase().startsWith('file://')) r = r.slice(7)
  try {
    r = decodeURIComponent(r)
  } catch {
    /* so lassen */
  }
  if (r === '~' || r.startsWith('~/')) return resolve(homedir(), r.slice(2))
  if (isAbsolute(r)) return resolve(r)
  return base ? resolve(base, r) : null
}

function hidden(abs: string): boolean {
  return abs.split(sep).some((s) => s.startsWith('.') && s !== '.' && s !== '..')
}

function escAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;')
}

export function inlineLocalAssets(html: string, root: string | null): InlineResult {
  const inlined: string[] = []
  const missing: string[] = []
  let total = 0

  const load = (ref: string, base: string | null, allowed: (ext: string) => boolean): { abs: string; buf: Buffer } | null => {
    const abs = toPath(ref, base)
    if (!abs || hidden(abs) || !allowed(extname(abs).toLowerCase())) return null
    try {
      const st = statSync(abs)
      if (!st.isFile() || st.size > MAX_FILE || total + st.size > MAX_TOTAL) return null
      const buf = readFileSync(abs)
      total += buf.length
      if (!inlined.includes(abs)) inlined.push(abs)
      return { abs, buf }
    } catch {
      return null
    }
  }
  const dataUrl = (ref: string, base: string | null): string | null => {
    const f = load(ref, base, (e) => e in MIME)
    return f ? `data:${MIME[extname(f.abs).toLowerCase()]};base64,${f.buf.toString('base64')}` : null
  }
  const miss = (ref: string) => {
    if (!missing.includes(ref)) missing.push(ref)
  }
  // url(...) in CSS: relativ zur CSS-Datei bzw. zum Arbeitsordner
  const cssUrls = (css: string, base: string | null): string =>
    css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (all, _q, ref: string) => {
      if (!isLocalRef(ref)) return all
      const d = dataUrl(ref, base)
      if (!d) {
        miss(ref)
        return all
      }
      return `url("${d}")`
    })

  let out = html
  // <link rel="stylesheet" href="…">
  out = out.replace(/<link\b[^>]*>/gi, (tag) => {
    if (!/\brel\s*=\s*["']?[^"'>]*stylesheet/i.test(tag)) return tag
    const m = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i.exec(tag)
    const ref = m ? (m[1] ?? m[2] ?? m[3] ?? '') : ''
    if (!isLocalRef(ref)) return tag
    const f = load(ref, root, (e) => CSS_EXT.has(e))
    if (!f) {
      miss(ref)
      return tag
    }
    const css = cssUrls(f.buf.toString('utf8'), dirname(f.abs))
    return `<style data-inlined-from="${escAttr(ref)}">\n${css.replace(/<\/style/gi, '<\\/style')}\n</style>`
  })
  // <script src="…"></script>
  out = out.replace(/<script\b([^>]*)\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*)>\s*<\/script>/gi, (tag, pre: string, a, b, c, post: string) => {
    const ref = a ?? b ?? c ?? ''
    if (!isLocalRef(ref)) return tag
    const f = load(ref, root, (e) => JS_EXT.has(e))
    if (!f) {
      miss(ref)
      return tag
    }
    return `<script${pre}${post}>\n${f.buf.toString('utf8').replace(/<\/script/gi, '<\\/script')}\n</script>`
  })
  // src/poster auf img, source, video, audio, input; xlink:href/href auf SVG-<image>/<use> nur bei Dateien mit Bild-Endung
  out = out.replace(/<(img|source|video|audio|input|image)\b[^>]*>/gi, (tag) =>
    tag.replace(/\b(src|poster|href|xlink:href)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi, (attr, name: string, a, b) => {
      const ref = a ?? b ?? ''
      if (!isLocalRef(ref)) return attr
      const d = dataUrl(ref, root)
      if (!d) {
        miss(ref)
        return attr
      }
      return `${name}="${d}"`
    })
  )
  // <style>…</style> und style="…" mit url()
  out = out.replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (all, open: string, css: string, close: string) =>
    /data-inlined-from/.test(open) ? all : open + cssUrls(css, root) + close
  )
  out = out.replace(/\bstyle\s*=\s*"([^"]*url\([^"]*)"/gi, (_all, css: string) => `style="${cssUrls(css.replace(/&quot;/g, "'"), root).replace(/"/g, '&quot;')}"`)

  return { html: out, inlined, missing }
}

/** Hinweis für Verweise, die nicht eingebettet werden konnten */
export function missingAssetsMessage(missing: string[], what: string): string {
  const list = missing.slice(0, 8).join(', ') + (missing.length > 8 ? ` (+${missing.length - 8})` : '')
  return (
    `${what} verweist auf lokale Dateien, die sich nicht einbetten ließen: ${list}. Artefakte und Boards laufen ohne Zugriff ` +
    `auf deinen Arbeitsordner – fehlt die Datei auch im Artefakt, erscheint die Seite ungestylt bzw. ohne Bilder. Gib die Pfade ` +
    `relativ zum Arbeitsordner oder absolut an (CSS, JS, Bilder, Schriften bis 5 MB) oder schreib CSS/Bilder inline (<style>, data:-URL) und speichere erneut.`
  )
}
