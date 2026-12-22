// Creates a GitHub release (tag v<version>, notes, download links) for versions listed in releases.json.
// Usage: node scripts/release/github-release.mjs <releases.json> [--all] [--dry-run]
//   default    only the newest version (CI, job "github-release" in release-mac.yml)
//   --all      every version in the list that has no release yet, oldest first; releases that still link
//              to the bucket get their links changed to alraune.work
//   --dry-run  print the notes, create nothing
// Env: GITHUB_TOKEN (contents: write), GITHUB_REPOSITORY (owner/repo)
// The files themselves stay in object storage; the release links to them through alraune.work/download/<file>.
// Apart from those links an existing release is never changed, so notes edited by hand on GitHub are kept.
import { readFileSync, realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const DOWNLOAD_BASE = 'https://alraune.work/download/'
const BUCKET_LINK = /https:\/\/[\w.-]+\.your-objectstorage\.com\/builds\//g

const PLATFORMS = {
  'macos-arm64': 'macOS (Apple Silicon)',
  'windows-x64': 'Windows (x64)',
  'linux-x64-appimage': 'Linux (x64, AppImage)',
  'linux-x64-deb': 'Linux (x64, .deb)',
}

// Commit subjects are plain text: no HTML, no Markdown formatting, and no @mention that would notify strangers
const plain = (s) =>
  s
    .replace(/[\\`*_[\]]/g, '\\$&')
    .replace(/</g, '&lt;')
    .replace(/@(?=\w)/g, '@\u200b')

export function releaseNotes(entry) {
  const changes = entry.changes?.length ? entry.changes : ['Internal changes only']
  // versions before 0.1.37 were built for the Mac only and have no "downloads"
  const downloads = entry.downloads?.length ? entry.downloads : [{ ...entry, platform: entry.platform ?? 'macos-arm64' }]
  return [
    '## Changes',
    '',
    ...changes.map((c) => `- ${plain(c)}`),
    '',
    '## Downloads',
    '',
    '| System | File | Size | SHA-256 |',
    '| --- | --- | --- | --- |',
    ...downloads.map(
      (d) =>
        `| ${PLATFORMS[d.platform] ?? d.platform} | [${d.file}](${DOWNLOAD_BASE}${d.file}) | ${(d.size / 1e6).toFixed(0)} MB | \`${d.sha256}\` |`
    ),
    '',
    `Built on ${entry.date.slice(0, 10)}.`,
    '',
  ].join('\n')
}

export function releaseBody(entry, newest) {
  return {
    tag_name: `v${entry.version}`,
    target_commitish: entry.sha,
    name: `Alraune ${entry.version}`,
    body: releaseNotes(entry),
    make_latest: newest ? 'true' : 'false',
  }
}

async function main() {
  const args = process.argv.slice(2)
  const path = args.find((a) => !a.startsWith('--'))
  if (!path) throw new Error('Usage: github-release.mjs <releases.json> [--all] [--dry-run]')
  const { releases } = JSON.parse(readFileSync(path, 'utf8'))
  if (!releases?.length) throw new Error('releases.json lists no versions')
  const todo = args.includes('--all') ? [...releases].reverse() : [releases[0]]

  if (args.includes('--dry-run')) {
    for (const e of todo) console.log(`# v${e.version} (${e.sha})\n\n${releaseNotes(e)}`)
    return
  }

  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo } = process.env
  if (!token || !repo) throw new Error('GITHUB_TOKEN and GITHUB_REPOSITORY are required')
  const api = (route, init) =>
    fetch(`${process.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repo}/${route}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'alraune-release',
      },
    })

  // GitHub limits bursts of new content
  const pause = () => (todo.length > 1 ? new Promise((r) => setTimeout(r, 1500)) : undefined)

  for (const entry of todo) {
    const tag = `v${entry.version}`
    const found = await api(`releases/tags/${tag}`)
    if (found.ok) {
      const { id, body } = await found.json()
      const fixed = (body ?? '').replace(BUCKET_LINK, DOWNLOAD_BASE)
      if (fixed === (body ?? '')) {
        console.log(`${tag}: already there`)
        continue
      }
      const res = await api(`releases/${id}`, { method: 'PATCH', body: JSON.stringify({ body: fixed }) })
      if (!res.ok) throw new Error(`${tag}: ${res.status} ${await res.text()}`)
      console.log(`${tag}: links changed to alraune.work`)
      await pause()
      continue
    }
    if (found.status !== 404) throw new Error(`${tag}: ${found.status} ${await found.text()}`)
    const res = await api('releases', { method: 'POST', body: JSON.stringify(releaseBody(entry, entry === releases[0])) })
    if (!res.ok) throw new Error(`${tag}: ${res.status} ${await res.text()}`)
    console.log(`${tag}: ${(await res.json()).html_url}`)
    await pause()
  }
}

// realpath: on macOS /tmp is a symlink, so the paths would differ and the script would silently do nothing
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) await main()
