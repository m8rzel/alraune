// Ergebnis-Dateien von SSH-Zielen: Adressen, Ausgabe des Sammelskripts, Zugriff nur auf Verzeichnetes.
// Der echte Kanal (Skript am Ziel, Holen der Datei) steht in tests/locations-live.test.ts (Docker live).
import { mkdtempSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { ensureLocalCopy, parseRemoteList, parseRemoteUrl, remoteInfo, remoteResultFilesMeta, remoteUrl } from '../src/main/threads/remote-result-files'

describe('Ergebnis-Dateien am SSH-Ziel', () => {
  it('Adressen ssh://host/pfad: hin und zurück, keine Pfadtricks, keine fremden Hosts', () => {
    expect(remoteUrl('mini', '/home/u/p/a.png')).toBe('ssh://mini/home/u/p/a.png')
    expect(parseRemoteUrl('ssh://mini/home/u/p/a.png')).toEqual({ host: 'mini', path: '/home/u/p/a.png' })
    expect(parseRemoteUrl('ssh://user@box.local/x')).toEqual({ host: 'user@box.local', path: '/x' })
    expect(parseRemoteUrl('ssh://mini/home/../etc/passwd')).toBeNull()
    expect(parseRemoteUrl('ssh://-oProxyCommand=x/a')).toBeNull() // wäre eine ssh-Option
    expect(parseRemoteUrl('ssh://mi ni/a')).toBeNull()
    expect(parseRemoteUrl('/home/u/a.png')).toBeNull()
  })

  it('liest die Ausgabe des Sammelskripts', () => {
    expect(parseRemoteList('git=1\n12\t./renders/a.png\n7\t/abs/b.pdf\nkaputt\n\tleer\n')).toEqual({
      git: true,
      files: [
        { size: 12, path: './renders/a.png' },
        { size: 7, path: '/abs/b.pdf' }
      ]
    })
    expect(parseRemoteList('git=0\n').git).toBe(false)
  })

  it('holt und zeigt nur, was ein Chat von genau diesem Ziel verzeichnet hat', async () => {
    const base = realpathSync(mkdtempSync(join(tmpdir(), 'remote-rf-')))
    initContext({ dataDir: join(base, 'data'), deviceName: 'Test' })
    const repo = getRepo()
    const p = repo.createProject({ name: 'Fern', path: '/home/u/p' })
    const t = repo.createThread({ projectId: p.id, title: 'T', harness: 'claude-code' })
    const url = remoteUrl('mini', '/home/u/p/renders/a.png')
    repo.addMessage({ projectId: p.id, threadId: t.id, role: 'thread', kind: 'result_files', content: '', meta: { ...remoteResultFilesMeta([{ path: url, kind: 'image', size: 2048, mtime: 1 }], 'mini', '/home/u/p') } })
    expect(remoteInfo(url)).toMatchObject({ exists: true, size: 2048, remote: 'mini', cached: false })
    // Nicht verzeichnet (anderer Host, anderer Pfad): weder Info noch Holen
    expect(remoteInfo(remoteUrl('anders', '/home/u/p/renders/a.png')).exists).toBe(false)
    expect(await ensureLocalCopy(remoteUrl('mini', '/etc/hosts'))).toBeNull()
    // Größer als erlaubt: wird nicht von selbst geholt (kein Verbindungsversuch)
    expect(await ensureLocalCopy(url, 1024)).toBeNull()
  })
})
