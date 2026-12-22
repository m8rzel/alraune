// Updates releases.json: new version first, with the commit subjects since the previous version.
// Usage (CI, job "manifest" in release-mac.yml): node scripts/release/manifest.mjs <releases.json> <version>
// The version's files arrive as JSON in ARTIFACTS, one entry each { platform, file, size, sha256, stable, signed? }:
//   platform  macos-arm64 | windows-x64 | linux-x64-appimage | linux-x64-deb
//   file      file name under builds/, stable the fixed name under latest/ (both in the bucket)
// The fields file/url/size/sha256/platform/signed of the version itself remain those of the Mac DMG (that is how the website reads them so far);
// all platforms are listed under downloads as well.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'

const [manifestPath, version] = process.argv.slice(2)
if (!version) throw new Error('Usage: manifest.mjs <releases.json> <version> (files in ARTIFACTS)')
const artifacts = JSON.parse(process.env.ARTIFACTS ?? '[]').filter((a) => a && a.file)
const mac = artifacts.find((a) => a.platform === 'macos-arm64')
if (!mac) throw new Error('ARTIFACTS without macos-arm64')

const KEEP = 100 // number of versions kept in the list
const MAX_CHANGES = 40

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim()
const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
const releases = Array.isArray(manifest.releases) ? manifest.releases : []
const sha = git('rev-parse', 'HEAD')
const prev = releases[0]?.sha

// Range since the last version; if its commit is unknown (first run, rewritten history): the last 20
let range = ['-20', 'HEAD']
if (prev) {
  try {
    git('merge-base', '--is-ancestor', prev, sha)
    range = [`${prev}..${sha}`]
  } catch {
    /* stay with the last 20 */
  }
}
// only changes to the desktop app (iPhone app, server and docs have their own paths)
const changes = git('log', '--no-merges', '--format=%s', ...range, '--', '.', ':!mobile', ':!server', ':!docs')
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, MAX_CHANGES)

// Public addresses go through alraune.work (website repo: src/lib/download.ts), never directly to the bucket
const base = 'https://alraune.work/download'
const OS = { 'macos-arm64': 'mac', 'windows-x64': 'windows', 'linux-x64-appimage': 'linux', 'linux-x64-deb': 'deb' }
const downloads = artifacts.map((a) => ({
  platform: a.platform,
  file: a.file,
  url: `${base}/${a.file}`,
  stableUrl: `${base}?os=${OS[a.platform]}`,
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
  // signed: the Mac app is signed and notarized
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
console.log(`releases.json: ${version}, ${downloads.map((d) => d.platform).join(', ')}, ${changes.length} changes`)
