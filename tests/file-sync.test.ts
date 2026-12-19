// Anhänge im Abgleich ohne Server: Verschlüsselung der Teile, Prüfung fremder Verweise, Dateinamen, Anzeige,
// und welche Dateien überhaupt hochgeladen würden (nur Kopien im Anhang-Ordner, keine Links nach draußen).
import { randomBytes } from 'node:crypto'
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { b64, newKey } from '@protocol'
import { joinAttachments } from '@shared/attachments'
import { cleanFileRefs, partsOf, safeFileName, withSyncedFiles } from '@shared/synced-files'
import type { SyncClient } from '../src/main/sync/client'
import { FileSync, openPart, sealPart } from '../src/main/sync/files'
import { cleanMeta } from '../src/main/sync/records'
import { makeDevice, tempRoot } from './handoff-fixture'

const BLOB = 'AAAAAAAAAAAAAAAAAAAAAA'

describe('Teile verschlüsseln', () => {
  it('Rundlauf; falsche Stelle, falsche Teilzahl, anderer Blob, verändert oder falscher Schlüssel scheitern', async () => {
    const key = await newKey()
    const plain = randomBytes(5000)
    const sealed = await sealPart(key, BLOB, 1, 3, plain)
    expect(sealed.length).toBe(plain.length + 40)
    expect(Buffer.from(await openPart(key, BLOB, 1, 3, sealed)).equals(plain)).toBe(true)
    await expect(openPart(key, BLOB, 0, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(key, BLOB, 1, 2, sealed)).rejects.toThrow(/entschlüsseln/) // gekürzt
    await expect(openPart(key, 'BBBBBBBBBBBBBBBBBBBBBB', 1, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(await newKey(), BLOB, 1, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    const bad = new Uint8Array(sealed)
    bad[30] ^= 1
    await expect(openPart(key, BLOB, 1, 3, bad)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(key, BLOB, 1, 3, sealed.subarray(0, 20))).rejects.toThrow(/zu kurz/)
    // leere Datei: ein leeres Teil
    expect(partsOf(0, 4096)).toBe(1)
    expect((await openPart(key, BLOB, 0, 1, await sealPart(key, BLOB, 0, 1, new Uint8Array()))).length).toBe(0)
  })
})

describe('Verweise aus fremder Hand', () => {
  const good = { b: BLOB, k: b64(randomBytes(32)), n: 'bericht.pdf', s: 10, h: 'a'.repeat(64), p: 4 * 1024 * 1024 }
  it('nimmt nur gültige Verweise in fester Form; Pfade im Namen fallen weg', () => {
    const extra = { ...good, b: 'CCCCCCCCCCCCCCCCCCCCCC', n: '../../.ssh/id_rsa', x: 'weg' }
    expect(cleanFileRefs([good, extra])).toEqual([good, { ...good, b: 'CCCCCCCCCCCCCCCCCCCCCC', n: 'id_rsa' }])
    for (const bad of [
      { ...good, b: 'kurz' },
      { ...good, b: '../../../etc/passwd/xx' },
      { ...good, k: 'zu-kurz' },
      { ...good, s: -1 },
      { ...good, s: 10_001 * 64 * 1024, p: 64 * 1024 }, // mehr Teile, als ein Server annimmt
      { ...good, h: 'xyz' },
      { ...good, p: 10 },
      { ...good, n: 5 },
      null,
      'text'
    ])
      expect(cleanFileRefs([bad])).toEqual([])
    // keine feste Größengrenze: 250 MB und 40 GB (genau 10 000 Teile) gehen durch
    expect(cleanFileRefs([{ ...good, s: 250 * 1024 * 1024 }])).toHaveLength(1)
    expect(cleanFileRefs([{ ...good, s: 10_000 * 4 * 1024 * 1024 }])).toHaveLength(1)
    expect(cleanFileRefs([{ ...good, s: 10_000 * 4 * 1024 * 1024 + 1 }])).toEqual([])
    expect(cleanFileRefs([good, good])).toHaveLength(1) // doppelt
    expect(cleanFileRefs('nein')).toEqual([])
    expect(cleanFileRefs(Array.from({ length: 30 }, (_, i) => ({ ...good, b: `${BLOB}${String(i).padStart(2, '0')}` })))).toHaveLength(20)
  })
  it('Dateinamen ohne Weg nach draußen', () => {
    expect(safeFileName('../../x')).toBe('x')
    expect(safeFileName('..')).toBe('_')
    expect(safeFileName('.bashrc')).toBe('_bashrc')
    expect(safeFileName('a\\b\\c.txt')).toBe('c.txt')
    expect(safeFileName('a\u0000b:c')).toBe('a_b_c')
    expect(safeFileName('')).toBe('anhang')
    expect(safeFileName('/')).toBe('anhang')
  })
  it('cleanMeta: files geht geprüft mit, files_local bleibt lokal', () => {
    const meta = JSON.stringify({ author: 'a', files: [{ ...good, z: 1 }], files_local: [{ b: BLOB, path: '/x', name: 'y' }], streaming: false })
    expect(JSON.parse(cleanMeta(meta))).toEqual({ author: 'a', files: [good] })
    expect(JSON.parse(cleanMeta(JSON.stringify({ files: [] })))).toEqual({})
  })
  it('Anzeige: geholte Dateien ersetzen die Datei-Anhänge aus dem Text, Kontext bleibt', () => {
    const list = [
      { kind: 'file' as const, path: '/anderes/geraet/a.pdf' },
      { kind: 'doc' as const, label: 'Notiz', content: 'x' }
    ]
    expect(withSyncedFiles(list, {})).toBe(list)
    expect(withSyncedFiles(list, { files_local: [{ b: BLOB, path: '/hier/bild.png', name: 'bild.png' }, { path: 5 }] })).toEqual([
      { kind: 'image', path: '/hier/bild.png', name: 'bild.png' },
      { kind: 'doc', label: 'Notiz', content: 'x' }
    ])
  })
})

describe('Was hochgeladen würde', () => {
  it('nur Kopien im Anhang-Ordner – keine Dateien daneben, keine Links aus dem Ordner hinaus', async () => {
    const root = tempRoot()
    const d = makeDevice(root, 'x')
    const p = d.repo.createProject({ name: 'P', path: join(root, 'proj') })
    const dir = join(d.dataDir, 'attachments', p.id, '2026-12', 'abc')
    mkdirSync(dir, { recursive: true })
    const secret = join(root, 'geheim.txt')
    writeFileSync(secret, 'privat')
    const link = join(dir, 'harmlos.txt')
    symlinkSync(secret, link)
    const sneaky = join(d.dataDir, 'attachments', p.id, '..', '..', 'leitstand.db')
    d.repo.addMessage({
      projectId: p.id,
      role: 'user',
      content: joinAttachments('x', [
        { kind: 'file', path: secret },
        { kind: 'file', path: link },
        { kind: 'file', path: sneaky }
      ])
    })
    // Thread-Nachricht (nicht vom Nutzer) mit einer echten Kopie: geht auch nicht
    const real = join(dir, 'echt.txt')
    writeFileSync(real, 'ok')
    d.repo.addMessage({ projectId: p.id, role: 'thread', content: joinAttachments('y', [{ kind: 'file', path: real }]) })
    const api = (): SyncClient => {
      throw new Error('kein Netz erwartet')
    }
    // Empfangene fremde Nachricht (anderer Autor bzw. ohne gültigen Autor) mit Verweis auf eine echte Kopie: nie hochladen
    d.repo.setSetting('sync.account', { id: 'acc_ich' })
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('fremd', [{ kind: 'file', path: real }]), meta: { author: 'acc_fremd' } })
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('unklar', [{ kind: 'file', path: real }]), meta: { author_unknown: true } })
    const fs = new FileSync({ repo: d.repo, dataDir: d.dataDir, api, emit: () => undefined, emitMessage: () => undefined })
    await fs.uploadFor('obj', p.id)
    expect(d.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_files').get()).toEqual({ n: 0 })
    // Gegenprobe: eine echte Kopie in einer Nachricht des Nutzers würde hochgeladen (hier scheitert es am fehlenden Netz)
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('z', [{ kind: 'file', path: real }]) })
    await fs.uploadFor('obj', p.id)
    expect(d.repo.db.prepare('SELECT path, state, error FROM sync_files').all()).toEqual([{ path: real, state: 'failed', error: 'kein Netz erwartet' }])
  })
})
