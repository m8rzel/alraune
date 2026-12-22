// Result files from SSH targets: addresses, output of the collection script, access only to what is listed.
// The real channel (script at the target, fetching the file) is in tests/locations-live.test.ts (Docker live).
import { existsSync, mkdirSync, mkdtempSync, realpathSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, test } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { REMOTE_CACHE_LIMITS, ensureLocalCopy, parseRemoteList, pruneRemoteCache, parseRemoteUrl, remoteInfo, remoteResultFilesMeta, remoteUrl } from '../src/main/threads/remote-result-files'

describe('result files at the SSH target', () => {
  it('addresses ssh://host/path: round trip, no path tricks, no foreign hosts', () => {
    expect(remoteUrl('mini', '/home/u/p/a.png')).toBe('ssh://mini/home/u/p/a.png')
    expect(parseRemoteUrl('ssh://mini/home/u/p/a.png')).toEqual({ host: 'mini', path: '/home/u/p/a.png' })
    expect(parseRemoteUrl('ssh://user@box.local/x')).toEqual({ host: 'user@box.local', path: '/x' })
    expect(parseRemoteUrl('ssh://mini/home/../etc/passwd')).toBeNull()
    expect(parseRemoteUrl('ssh://-oProxyCommand=x/a')).toBeNull() // would be an ssh option
    expect(parseRemoteUrl('ssh://mi ni/a')).toBeNull()
    expect(parseRemoteUrl('/home/u/a.png')).toBeNull()
  })

  it('reads the output of the collection script', () => {
    expect(parseRemoteList('git=1\n12\t./renders/a.png\n7\t/abs/b.pdf\nkaputt\n\tleer\n')).toEqual({
      git: true,
      files: [
        { size: 12, path: './renders/a.png' },
        { size: 7, path: '/abs/b.pdf' }
      ]
    })
    expect(parseRemoteList('git=0\n').git).toBe(false)
  })

  it('fetches and shows only what a chat from exactly this target has listed', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'remote-rf-')))
    initContext({ dataDir: join(base, 'data'), deviceName: 'Test' })
    const repo = getRepo()
    const p = repo.createProject({ name: 'Fern', path: '/home/u/p' })
    const t = repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    const url = remoteUrl('mini', '/home/u/p/renders/a.png')
    repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'result_files', content: '', meta: { ...remoteResultFilesMeta([{ path: url, kind: 'image', size: 2048, mtime: 1 }], 'mini', '/home/u/p') } })
    expect(remoteInfo(url)).toMatchObject({ exists: true, size: 2048, remote: 'mini', cached: false })
    // Not listed (other host, other path): neither info nor fetch
    expect(remoteInfo(remoteUrl('anders', '/home/u/p/renders/a.png')).exists).toBe(false)
    expect(await ensureLocalCopy(remoteUrl('mini', '/etc/hosts'))).toBeNull()
    // Larger than allowed: is not fetched by itself (no connection attempt)
    expect(await ensureLocalCopy(url, 1024)).toBeNull()
  })
})

describe('cleaning up the cache', () => {
  const mk = (dir: string, name: string, bytes: number, ageDays: number, file = 'bild.png') => {
    const d = join(dir, name)
    mkdirSync(d, { recursive: true })
    const p = join(d, file)
    writeFileSync(p, Buffer.alloc(bytes))
    const t = new Date(Date.now() - ageDays * 86400_000)
    utimesSync(p, t, t)
    return d
  }

  test('only own entries, age and size, running transfer stays', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-cache-'))
    const alt = mk(dir, 'aaaaaaaaaaaaaaaa', 10, 30)
    const a = mk(dir, 'bbbbbbbbbbbbbbbb', 600, 3)
    const b = mk(dir, 'cccccccccccccccc', 600, 2)
    const c = mk(dir, 'dddddddddddddddd', 600, 1)
    const part = mk(dir, 'eeeeeeeeeeeeeeee', 900, 0, 'gross.zip.part')
    const fremd = mk(dir, 'nicht-meins', 5000, 400)
    expect(pruneRemoteCache({ maxBytes: 1500, maxAgeDays: 14 }, dir)).toBe(2)
    expect(existsSync(alt)).toBe(false)
    // Oldest first, until below the limit (running .part does not count)
    expect(existsSync(a)).toBe(false)
    expect(existsSync(b)).toBe(true)
    expect(existsSync(c)).toBe(true)
    expect(existsSync(part)).toBe(true)
    expect(existsSync(fremd)).toBe(true)
  })

  test('a link with a matching name is never followed', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ls-cache-'))
    const draussen = mkdtempSync(join(tmpdir(), 'ls-draussen-'))
    writeFileSync(join(draussen, 'wichtig.txt'), Buffer.alloc(5000))
    symlinkSync(draussen, join(dir, 'ffffffffffffffff'))
    pruneRemoteCache({ maxBytes: 1, maxAgeDays: 0 }, dir)
    expect(existsSync(join(draussen, 'wichtig.txt'))).toBe(true)
  })

  test('missing folder is not an error', () => {
    expect(pruneRemoteCache(REMOTE_CACHE_LIMITS, join(tmpdir(), 'gibt-es-nicht-' + Date.now()))).toBe(0)
  })
})
