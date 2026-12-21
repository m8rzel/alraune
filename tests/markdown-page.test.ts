import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { markdownPage, upgradeLegacyMarkdownPage } from '../src/main/hub/markdown-page'

const LEGACY = (title: string, md: string) => `<!DOCTYPE html>
<html lang="de"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:15px/1.6 -apple-system,system-ui,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;color:#1f1f1f}
pre{white-space:pre-wrap;word-wrap:break-word;font:inherit}</style></head>
<body><pre>${md}</pre></body></html>
`

describe('Markdown-Vorschauseite', () => {
  let dir = ''
  afterEach(() => dir && rmSync(dir, { recursive: true, force: true }))

  it('setzt Überschriften, Fett, Listen und Tabellen statt Rohtext', () => {
    const html = markdownPage('Bericht', '# Titel\n\n**fett** und `code`\n\n- eins\n\n| a | b |\n|---|---|\n| 1 | 2 |')
    expect(html).toContain('<h1>Titel</h1>')
    expect(html).toContain('<strong>fett</strong>')
    expect(html).toContain('<li>eins</li>')
    expect(html).toContain('<table>')
    expect(html).not.toContain('# Titel')
  })

  it('übernimmt kein rohes HTML und keine javascript:-Links', () => {
    const html = markdownPage('x', '<script>alert(1)</script>\n\n[a](javascript:alert(1))')
    expect(html).not.toContain('<script>alert')
    expect(html).not.toContain('javascript:')
  })

  it('setzt alte Rohtext-Seiten aus der Quelle daneben neu', () => {
    dir = mkdtempSync(join(tmpdir(), 'md-page-'))
    writeFileSync(join(dir, 'index.md'), '## Kurzfazit\n\n**wichtig**')
    const file = join(dir, 'index.html')
    const out = upgradeLegacyMarkdownPage(file, LEGACY('A &amp; B', '## Kurzfazit\n\n**wichtig**'))
    expect(out).toContain('<h2>Kurzfazit</h2>')
    expect(out).toContain('<title>A &amp; B</title>')
  })

  it('lässt andere Seiten unverändert', () => {
    dir = mkdtempSync(join(tmpdir(), 'md-page-'))
    writeFileSync(join(dir, 'index.md'), '# x')
    expect(upgradeLegacyMarkdownPage(join(dir, 'index.html'), '<html><body><h1>eigene Seite</h1></body></html>')).toBeNull()
    expect(upgradeLegacyMarkdownPage(join(dir, 'board.html'), LEGACY('t', '# x'))).toBeNull()
  })
})
