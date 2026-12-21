// Markdown als lesbare HTML-Seite: Vorschauseite eines Markdown-Artefakts (iframe, iPhone-Vorschau) und HTML-Export.
// GFM (Tabellen, Aufgaben, Durchgestrichen, Autolinks); rohes HTML im Text und javascript:-Links setzt micromark nicht um.
import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { micromark } from 'micromark'
import { gfm, gfmHtml } from 'micromark-extension-gfm'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function markdownToHtml(md: string): string {
  return micromark(md, { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
}

/** Ganze Seite um bereits gesetztes HTML (hell und dunkel). */
export function markdownDocument(title: string, body: string): string {
  return `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>
:root{color-scheme:light dark}body{font:16px/1.65 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;max-width:760px;margin:48px auto;padding:0 24px}
h1,h2,h3{line-height:1.25}img{max-width:100%}pre,code{font:13px/1.5 ui-monospace,Menlo,monospace}pre{padding:12px 14px;border-radius:8px;background:#8881;overflow:auto}
table{border-collapse:collapse}th,td{border:1px solid #8884;padding:6px 10px}blockquote{margin:0;padding-left:14px;border-left:3px solid #8886;color:#777}
</style></head><body>
${body}
</body></html>
`
}

/** Vorschauseite eines Markdown-Artefakts: gerendert statt Rohtext. */
export function markdownPage(title: string, md: string): string {
  return markdownDocument(title, markdownToHtml(md))
}

// Frühere Vorschauseiten zeigten den Markdown-Quelltext nur als <pre> – erkennbar an genau diesem Stil
const LEGACY_MARK = 'pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style></head>\n<body><pre>'

/**
 * Ältere Markdown-Artefakte haben noch die Rohtext-Seite: beim Ausliefern aus der Quelle daneben neu setzen.
 * null: keine solche Seite (oder keine Quelle), dann bleibt die Datei, wie sie ist.
 */
export function upgradeLegacyMarkdownPage(file: string, body: Buffer | string): string | null {
  if (!/^(index|vorschau)\.html$/.test(basename(file))) return null
  const html = typeof body === 'string' ? body : body.toString('utf8')
  if (!html.includes(LEGACY_MARK)) return null
  const dir = dirname(file)
  const md = readdirSync(dir).find((f) => /\.(md|markdown)$/i.test(f) && lstatSync(join(dir, f)).isFile())
  if (!md) return null
  const title = (/<title>([^<]*)<\/title>/.exec(html)?.[1] ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
  return markdownPage(title, readFileSync(join(dir, md), 'utf8'))
}
