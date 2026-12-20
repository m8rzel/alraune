// Schreibt releases.json fort: neue Version vorn, mit den Commit-Betreffen seit der vorigen Version.
// Aufruf (CI): node scripts/release/manifest.mjs <releases.json> <dmg> <version> <dateiname> <s3-endpoint> <bucket>
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync, statSync, writeFileSync } from 'node:fs'

const [manifestPath, dmgPath, version, fileName, endpoint, bucket] = process.argv.slice(2)
if (!bucket) throw new Error('Aufruf: manifest.mjs <releases.json> <dmg> <version> <datei> <endpoint> <bucket>')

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
// nur Änderungen an der Mac-App (iPhone-App, Server und Doku haben eigene Wege)
const changes = git('log', '--no-merges', '--format=%s', ...range, '--', '.', ':!mobile', ':!server', ':!docs')
  .split('\n')
  .map((s) => s.trim())
  .filter(Boolean)
  .slice(0, MAX_CHANGES)

const host = new URL(endpoint).host
const base = `https://${bucket}.${host}`
const entry = {
  version,
  date: new Date().toISOString(),
  sha,
  file: fileName,
  url: `${base}/builds/${fileName}`,
  size: statSync(dmgPath).size,
  sha256: createHash('sha256').update(readFileSync(dmgPath)).digest('hex'),
  platform: 'macos-arm64',
  // SIGNED=1 setzt die CI, wenn die App signiert und notarisiert ist
  signed: process.env.SIGNED === '1',
  changes,
}
const next = [entry, ...releases.filter((r) => r.version !== version)].slice(0, KEEP)
writeFileSync(
  manifestPath,
  JSON.stringify({ latest: { ...entry, stableUrl: `${base}/latest/Alraune-arm64.dmg` }, releases: next }, null, 2) + '\n'
)
console.log(`releases.json: ${version}, ${changes.length} Änderungen`)
