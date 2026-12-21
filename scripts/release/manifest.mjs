// Schreibt releases.json fort: neue Version vorn, mit den Commit-Betreffen seit der vorigen Version.
// Aufruf (CI, Job „manifest“ in release-mac.yml): node scripts/release/manifest.mjs <releases.json> <version> <s3-endpoint> <bucket>
// Die Dateien der Version kommen als JSON in ARTIFACTS, je Eintrag { platform, file, size, sha256, stable, signed? }:
//   platform  macos-arm64 | windows-x64 | linux-x64-appimage | linux-x64-deb
//   file      Dateiname unter builds/, stable der feste Name unter latest/
// Die Felder file/url/size/sha256/platform/signed der Version selbst bleiben die der Mac-DMG (so liest sie die Website bisher);
// alle Plattformen stehen zusätzlich unter downloads.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const [manifestPath, version, endpoint, bucket] = process.argv.slice(2)
if (!bucket) throw new Error('Aufruf: manifest.mjs <releases.json> <version> <endpoint> <bucket> (Dateien in ARTIFACTS)')
const artifacts = JSON.parse(process.env.ARTIFACTS ?? '[]').filter((a) => a && a.file)
const mac = artifacts.find((a) => a.platform === 'macos-arm64')
if (!mac) throw new Error('ARTIFACTS ohne macos-arm64')

const KEEP = 100 // so viele Versionen bleiben in der Liste
const MAX_CHANGES = 40

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const releases = Array.isArray(manifest.releases) ? manifest.releases : []
const sha = git('rev-parse', 'HEAD')
const prev = releases[0]?.sha

// Bereich seit der letzten Version; ist deren Commit unbekannt (erster Lauf, umgeschriebene Historie): die letzten 20
let range = ['-20', 'HEAD']
if (prev) {
  try {
    git('merge-base', '--is-ancestor', prev, sha)
    range = [`${prev}..${sha}`]
  } catch {
    /* bleibt bei den letzten 20 */
  }
}
// nur Änderungen an der Desktop-App (iPhone-App, Server und Doku haben eigene Wege)
const changes = git('log', '--no-merges', '--format=%s', ...range, '--', '.', ':!mobile', ':!server', ':!docs')
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, MAX_CHANGES)

const host = new URL(endpoint).host
const base = `https://${bucket}.${host}`
const downloads = artifacts.map((a) => ({
  platform: a.platform,
  file: a.file,
  url: `${base}/builds/${a.file}`,
  stableUrl: `${base}/latest/${a.stable}`,
  size: Number(a.size),
  sha256: a.sha256,
  signed: a.signed === true || a.signed === '1',
}))
const macDl = downloads.find((d) => d.platform === 'macos-arm64')
const entry = {
  version,
  date: new Date().toISOString(),
  sha,
  file: macDl.file,
  url: macDl.url,
  size: macDl.size,
  sha256: macDl.sha256,
  platform: 'macos-arm64',
  // signed: die Mac-App ist signiert und notarisiert
  signed: macDl.signed,
  downloads: downloads.map(({ stableUrl, ...d }) => d),
  changes,
}
const next = [entry, ...releases.filter((r) => r.version !== version)].slice(0, KEEP)
writeFileSync(
  manifestPath,
  JSON.stringify(
    { latest: { ...entry, stableUrl: macDl.stableUrl, downloads: downloads }, releases: next },
    null,
    2
  ) + '\n'
)
console.log(`releases.json: ${version}, ${downloads.map((d) => d.platform).join(', ')}, ${changes.length} Änderungen`)
