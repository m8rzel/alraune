#!/usr/bin/env node
// Erzeugt die Lizenzhinweise der mitgelieferten Fremdpakete aus package-lock.json und node_modules.
//   node scripts/third-party-notices.cjs            → App (build/licenses/THIRD_PARTY_NOTICES.md, liegt dann im App-Paket)
//   node scripts/third-party-notices.cjs server     → server/THIRD_PARTY_NOTICES.md
//   node scripts/third-party-notices.cjs mobile     → mobile/THIRD_PARTY_NOTICES.md
// Nach `npm install` im jeweiligen Ordner und nach jeder Änderung der Abhängigkeiten neu laufen lassen.
'use strict'
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const target = process.argv[2] || 'app'
const conf = {
  app: { dir: root, out: path.join(root, 'build/licenses/THIRD_PARTY_NOTICES.md'), title: 'Alraune (Desktop-App)' },
  server: { dir: path.join(root, 'server'), out: path.join(root, 'server/THIRD_PARTY_NOTICES.md'), title: 'Alraune Sync-Server' },
  mobile: { dir: path.join(root, 'mobile'), out: path.join(root, 'mobile/THIRD_PARTY_NOTICES.md'), title: 'Alraune Mobile' },
}[target]
if (!conf) {
  console.error('Unbekanntes Ziel: ' + target + ' (app, server oder mobile)')
  process.exit(1)
}

// Vite bündelt in der App auch diese devDependencies in den Renderer; sie werden also mit ausgeliefert.
const BUNDLED_DEV = target === 'app' ? [/^pdfjs-dist$/, /^@fontsource(-variable)?\//] : []

const lock = JSON.parse(fs.readFileSync(path.join(conf.dir, 'package-lock.json'), 'utf8'))
const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.|-|$)/i

const rows = []
for (const [key, meta] of Object.entries(lock.packages || {})) {
  if (!key || !key.includes('node_modules/')) continue
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
  if (meta.dev && !BUNDLED_DEV.some((re) => re.test(name))) continue
  if (meta.optional && !fs.existsSync(path.join(conf.dir, key))) continue
  const pkgDir = path.join(conf.dir, key)
  let pkg = {}
  try { pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')) } catch {}
  let license = meta.license || pkg.license || (pkg.licenses && pkg.licenses.map((l) => l.type || l).join(' OR ')) || 'UNBEKANNT'
  if (typeof license === 'object') license = license.type || JSON.stringify(license)
  let repo = pkg.repository
  if (repo && typeof repo === 'object') repo = repo.url
  if (typeof repo === 'string') repo = repo.replace(/^git\+/, '').replace(/\.git$/, '').replace(/^github:/, 'https://github.com/')
  const texts = []
  try {
    for (const f of fs.readdirSync(pkgDir)) {
      if (LICENSE_FILE.test(f) && fs.statSync(path.join(pkgDir, f)).isFile()) texts.push(fs.readFileSync(path.join(pkgDir, f), 'utf8').trim())
    }
  } catch {}
  rows.push({ name, version: meta.version || pkg.version || '', license, repo: repo || '', text: texts.join('\n\n') })
}

// gleiche Paketversion nur einmal
const seen = new Set()
const list = rows
  .filter((r) => { const k = r.name + '@' + r.version; if (seen.has(k)) return false; seen.add(k); return true })
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

const counts = {}
for (const r of list) counts[r.license] = (counts[r.license] || 0) + 1

let md = '# Lizenzhinweise für Fremdsoftware: ' + conf.title + '\n\n'
md += 'Diese Datei ist erzeugt (`node scripts/third-party-notices.cjs' + (target === 'app' ? '' : ' ' + target) + '`). '
md += 'Sie nennt die mit ausgelieferten Pakete Dritter, ihre Lizenz und, wo vorhanden, den Lizenztext. '
md += 'Die Rechte an diesen Paketen liegen bei ihren jeweiligen Urhebern.\n\n'
md += '## Übersicht\n\n| Lizenz | Pakete |\n|---|---|\n'
for (const [l, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) md += '| ' + l + ' | ' + n + ' |\n'
if (target === 'app') {
  md += '\nZusätzlich enthalten, ohne npm-Paket zur Laufzeit:\n\n'
  md += '- Symbole aus **@lobehub/icons-static-svg** (MIT, Copyright (c) 2023 LobeHub, <https://github.com/lobehub/lobe-icons>) '
  md += 'und **simple-icons** (CC0 1.0, <https://simpleicons.org>), erzeugt nach `src/renderer/src/lib/brand-icons.ts`. '
  md += 'Die Marken und Logos gehören ihren Inhabern, siehe `TRADEMARKS.md`.\n'
  md += '- Schriften Inter, JetBrains Mono, Space Grotesk und Space Mono unter der SIL Open Font License 1.1 (Texte unter `licenses/fonts/`).\n'
  md += '- Electron und Chromium: deren Lizenzhinweise liegen im App-Paket (`LICENSE`, `LICENSES.chromium.html`).\n'
}
md += '\n## Pakete\n'
for (const r of list) {
  md += '\n### ' + r.name + ' ' + r.version + '\n\nLizenz: ' + r.license + (r.repo ? ' · Quelle: ' + r.repo : '') + '\n'
  if (r.text) md += '\n```text\n' + r.text.replace(/```/g, "'''") + '\n```\n'
}

fs.mkdirSync(path.dirname(conf.out), { recursive: true })
fs.writeFileSync(conf.out, md)
console.log(path.relative(root, conf.out) + ': ' + list.length + ' Pakete, ' + JSON.stringify(counts))
