#!/usr/bin/env node
// Generates the license notices for bundled third-party packages from package-lock.json and node_modules.
//   node scripts/third-party-notices.cjs            → app (build/licenses/THIRD_PARTY_NOTICES.md, then shipped in the app bundle)
//   node scripts/third-party-notices.cjs server     → server/THIRD_PARTY_NOTICES.md
//   node scripts/third-party-notices.cjs mobile     → mobile/THIRD_PARTY_NOTICES.md
// Run again after `npm install` in the respective folder and after every dependency change.
'use strict'
const fs = require('fs')
const path = require('path')

const root = path.resolve(__dirname, '..')
const target = process.argv[2] || 'app'
const conf = {
  app: { dir: root, out: path.join(root, 'build/licenses/THIRD_PARTY_NOTICES.md'), title: 'Alraune (desktop app)' },
  server: { dir: path.join(root, 'server'), out: path.join(root, 'server/THIRD_PARTY_NOTICES.md'), title: 'Alraune sync server' },
  mobile: { dir: path.join(root, 'mobile'), out: path.join(root, 'mobile/THIRD_PARTY_NOTICES.md'), title: 'Alraune Mobile' },
}[target]
if (!conf) {
  console.error('Unknown target: ' + target + ' (app, server or mobile)')
  process.exit(1)
}

// 3D models (cad.vite.ts): CAD layer with its dependencies, kernel and viewer
const CAD = [/^brepjs$/, /^flatbush$/, /^flatqueue$/, /^opentype\.js$/, /^string\.prototype\.codepointat$/, /^tiny-inflate$/, /^occt-wasm$/, /^three$/]
// In the app, Vite also bundles these devDependencies into the renderer, so they are shipped too.
const BUNDLED_DEV = target === 'app' ? [/^pdfjs-dist$/, /^@fontsource(-variable)?\//, ...CAD] : []

// The app's 3D Runa is packed from the desktop's code (mobile/scripts/build-runa-figure.mjs), so its three.js is not in mobile/node_modules
const FROM_ROOT = target === 'mobile' ? ['three'] : []

const lock = JSON.parse(fs.readFileSync(path.join(conf.dir, 'package-lock.json'), 'utf8'))
const LICENSE_FILE = /^((licen[cs]e|copying|notice)([._-]|$)|occt_lgpl_exception|source\.txt$)/i

const rows = []
const packages = Object.entries(lock.packages || {}).map(([key, meta]) => [conf.dir, key, meta])
if (FROM_ROOT.length) {
  const rootLock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'))
  for (const n of FROM_ROOT) packages.push([root, 'node_modules/' + n, { ...rootLock.packages['node_modules/' + n], dev: false }])
}
for (const [dir, key, meta] of packages) {
  if (!key || !key.includes('node_modules/')) continue
  const name = key.slice(key.lastIndexOf('node_modules/') + 'node_modules/'.length)
  if (meta.dev && !BUNDLED_DEV.some((re) => re.test(name))) continue
  if (meta.optional && !fs.existsSync(path.join(dir, key))) continue
  const pkgDir = path.join(dir, key)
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

// same package version only once
const seen = new Set()
const list = rows
  .filter((r) => { const k = r.name + '@' + r.version; if (seen.has(k)) return false; seen.add(k); return true })
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version))

const counts = {}
for (const r of list) counts[r.license] = (counts[r.license] || 0) + 1

let md = '# Third-party software notices: ' + conf.title + '\n\n'
md += 'This file is generated (`node scripts/third-party-notices.cjs' + (target === 'app' ? '' : ' ' + target) + '`). '
md += 'It lists the bundled third-party packages, their license and, where available, the license text. '
md += 'The rights to these packages belong to their respective authors.\n\n'
md += '## Overview\n\n| License | Packages |\n|---|---|\n'
for (const [l, n] of Object.entries(counts).sort((a, b) => b[1] - a[1])) md += '| ' + l + ' | ' + n + ' |\n'
if (target === 'app') {
  md += '\nAlso included, without an npm package at runtime:\n\n'
  md += '- Icons from **@lobehub/icons-static-svg** (MIT, Copyright (c) 2023 LobeHub, <https://github.com/lobehub/lobe-icons>) '
  md += 'and **simple-icons** (CC0 1.0, <https://simpleicons.org>), generated into `src/renderer/src/lib/brand-icons.ts`. '
  md += 'The trademarks and logos belong to their owners, see `TRADEMARKS.md`.\n'
  md += '- Fonts Inter, JetBrains Mono, Space Grotesk and Space Mono under the SIL Open Font License 1.1 (texts under `licenses/fonts/`).\n'
  md += '- CAD kernel **Open CASCADE Technology** (LGPL-2.1-only WITH OCCT-exception-1.0) as `out/cad/occt-wasm.wasm`, unmodified from the package occt-wasm. '
  md += 'It is a separate file next to the app archive (`app.asar.unpacked/out/cad/`) and can be replaced by a build of your own; where to get the source: see occt-wasm below.\n'
  md += '- Electron and Chromium: their license notices are included in the app bundle (`LICENSE`, `LICENSES.chromium.html`).\n'
}
if (target === 'mobile') {
  md += '\nAlso included, without an npm package at runtime:\n\n'
  md += '- Harness logos from **@lobehub/icons-static-svg** (MIT, Copyright (c) 2023 LobeHub, <https://github.com/lobehub/lobe-icons>), generated into `mobile/src/lib/harnessIcons.ts`. '
  md += 'The trademarks and logos belong to their owners, see `TRADEMARKS.md`.\n'
}
md += '\n## Packages\n'
for (const r of list) {
  md += '\n### ' + r.name + ' ' + r.version + '\n\nLicense: ' + r.license + (r.repo ? ' · Source: ' + r.repo : '') + '\n'
  if (r.text) md += '\n```text\n' + r.text.replace(/```/g, "'''") + '\n```\n'
}

fs.mkdirSync(path.dirname(conf.out), { recursive: true })
fs.writeFileSync(conf.out, md)
console.log(path.relative(root, conf.out) + ': ' + list.length + ' Pakete, ' + JSON.stringify(counts))
