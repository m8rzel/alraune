import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'

const run = promisify(execFile)
const script = resolve('scripts/release/github-release.mjs')
const version = (n: number, extra = {}) => ({
  version: `0.1.${n}`,
  date: '2026-12-22T10:00:00.000Z',
  sha: `sha${n}`,
  file: `Alraune-0.1.${n}-arm64.dmg`,
  url: `https://files.test/Alraune-0.1.${n}-arm64.dmg`,
  size: 150_000_000,
  sha256: `sum${n}`,
  platform: 'macos-arm64',
  changes: [`Change ${n}`],
  ...extra,
})

let dir: string
let list: string
let server: Server
let url: string
let existing: string[]
let existingBody: string
let patched: string[]
let created: { tag_name: string; target_commitish: string; make_latest: string; body: string }[]

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'gh-release-'))
  list = join(dir, 'releases.json')
  existing = []
  existingBody = 'Edited by hand'
  patched = []
  created = []
  server = createServer((req, res) => {
    if (req.method === 'GET') {
      res.statusCode = existing.includes(req.url!.split('/').pop()!) ? 200 : 404
      return void res.end(JSON.stringify({ id: 7, body: existingBody }))
    }
    let body = ''
    req.on('data', (c) => (body += c))
    req.on('end', () => {
      if (req.method === 'PATCH') {
        patched.push(JSON.parse(body).body)
        return void res.end('{}')
      }
      created.push(JSON.parse(body))
      res.statusCode = 201
      res.end('{"html_url":"ok"}')
    })
  })
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r))
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
})
afterEach(() => {
  server.close()
  rmSync(dir, { recursive: true, force: true })
})

const release = (releases: unknown[], ...args: string[]) => {
  writeFileSync(list, JSON.stringify({ releases }))
  return run(process.execPath, [script, list, ...args], {
    // Without ELECTRON_RUN_AS_NODE, npm test (runs in Electron) would open a real Electron app here that never exits
    env: { PATH: process.env.PATH, ELECTRON_RUN_AS_NODE: '1', GITHUB_TOKEN: 't', GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: url },
  })
}

it('releases only the newest version, on its own commit', async () => {
  await release([version(3), version(2)])
  expect(created.map((r) => [r.tag_name, r.target_commitish, r.make_latest])).toEqual([['v0.1.3', 'sha3', 'true']])
})

it('leaves an existing release alone', async () => {
  existing = ['v0.1.3']
  await release([version(3)])
  expect(created).toEqual([])
  expect(patched).toEqual([])
})

it('--all adds the missing versions, oldest first, and only the newest is "latest"', async () => {
  existing = ['v0.1.2']
  await release([version(3), version(2), version(1)], '--all')
  expect(created.map((r) => [r.tag_name, r.make_latest])).toEqual([
    ['v0.1.1', 'false'],
    ['v0.1.3', 'true'],
  ])
})

it('notes list changes and all downloads, without mentions or markup from commit subjects', async () => {
  const win = { platform: 'windows-x64', file: 'A.exe', url: 'https://files.test/A.exe', size: 1e8, sha256: 'w' }
  await release([version(3, { changes: ['Ask @someone about <b>*this*</b>'], downloads: [version(3), win] })])
  const { body } = created[0]
  expect(body).toContain('- Ask @\u200bsomeone about &lt;b>\\*this\\*&lt;/b>')
  expect(body).toContain('| macOS (Apple Silicon) | [Alraune-0.1.3-arm64.dmg](https://alraune.work/download/Alraune-0.1.3-arm64.dmg) | 150 MB | `sum3` |')
  expect(body).toContain('| Windows (x64) | [A.exe](https://alraune.work/download/A.exe) | 100 MB | `w` |')
})

it('also runs when started through a symlink (like /tmp on macOS)', async () => {
  const link = join(dir, 'release-scripts')
  symlinkSync(resolve('scripts/release'), link)
  writeFileSync(list, JSON.stringify({ releases: [version(3)] }))
  const { stdout } = await run(process.execPath, [join(link, 'github-release.mjs'), list, '--dry-run'])
  expect(stdout).toContain('# v0.1.3')
})

it('changes only the bucket links of an existing release', async () => {
  existing = ['v0.1.3']
  existingBody = 'Edited by hand [x.dmg](https://alraune.nbg1.your-objectstorage.com/builds/x.dmg) kept'
  await release([version(3)])
  expect(created).toEqual([])
  expect(patched).toEqual(['Edited by hand [x.dmg](https://alraune.work/download/x.dmg) kept'])
})
