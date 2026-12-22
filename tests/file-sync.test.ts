// Attachments in sync without a server: encryption of the parts, checking foreign references, file names, display,
// and which files would be uploaded at all (only copies in the attachment folder, no links to the outside).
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

describe('Encrypting parts', () => {
  it('round trip; wrong position, wrong part count, different blob, modified or wrong key fail', async () => {
    const key = await newKey()
    const plain = randomBytes(5000)
    const sealed = await sealPart(key, BLOB, 1, 3, plain)
    expect(sealed.length).toBe(plain.length + 40)
    expect(Buffer.from(await openPart(key, BLOB, 1, 3, sealed)).equals(plain)).toBe(true)
    await expect(openPart(key, BLOB, 0, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(key, BLOB, 1, 2, sealed)).rejects.toThrow(/entschlüsseln/) // truncated
    await expect(openPart(key, 'BBBBBBBBBBBBBBBBBBBBBB', 1, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(await newKey(), BLOB, 1, 3, sealed)).rejects.toThrow(/entschlüsseln/)
    const bad = new Uint8Array(sealed)
    bad[30] ^= 1
    await expect(openPart(key, BLOB, 1, 3, bad)).rejects.toThrow(/entschlüsseln/)
    await expect(openPart(key, BLOB, 1, 3, sealed.subarray(0, 20))).rejects.toThrow(/zu kurz/)
    // empty file: one empty part
    expect(partsOf(0, 4096)).toBe(1)
    expect((await openPart(key, BLOB, 0, 1, await sealPart(key, BLOB, 0, 1, new Uint8Array()))).length).toBe(0)
  })
})

describe('References from foreign hands', () => {
  const good = { b: BLOB, k: b64(randomBytes(32)), n: 'bericht.pdf', s: 10, h: 'a'.repeat(64), p: 4 * 1024 * 1024 }
  it('accepts only valid references in a fixed form; paths in the name are dropped', () => {
    const extra = { ...good, b: 'CCCCCCCCCCCCCCCCCCCCCC', n: '../../.ssh/id_rsa', x: 'weg' }
    expect(cleanFileRefs([good, extra])).toEqual([good, { ...good, b: 'CCCCCCCCCCCCCCCCCCCCCC', n: 'id_rsa' }])
    for (const bad of [
      { ...good, b: 'kurz' },
      { ...good, b: '../../../etc/passwd/xx' },
      { ...good, k: 'zu-kurz' },
      { ...good, s: -1 },
      { ...good, s: 10_001 * 64 * 1024, p: 64 * 1024 }, // more parts than a server accepts
      { ...good, h: 'xyz' },
      { ...good, p: 10 },
      { ...good, n: 5 },
      null,
      'text'
    ])
      expect(cleanFileRefs([bad])).toEqual([])
    // no fixed size limit: 250 MB and 40 GB (exactly 10 000 parts) go through
    expect(cleanFileRefs([{ ...good, s: 250 * 1024 * 1024 }])).toHaveLength(1)
    expect(cleanFileRefs([{ ...good, s: 10_000 * 4 * 1024 * 1024 }])).toHaveLength(1)
    expect(cleanFileRefs([{ ...good, s: 10_000 * 4 * 1024 * 1024 + 1 }])).toEqual([])
    expect(cleanFileRefs([good, good])).toHaveLength(1) // duplicate
    expect(cleanFileRefs('nein')).toEqual([])
    expect(cleanFileRefs(Array.from({ length: 30 }, (_, i) => ({ ...good, b: `${BLOB}${String(i).padStart(2, '0')}` })))).toHaveLength(20)
  })
  it('file names without a way to the outside', () => {
    expect(safeFileName('../../x')).toBe('x')
    expect(safeFileName('..')).toBe('_')
    expect(safeFileName('.bashrc')).toBe('_bashrc')
    expect(safeFileName('a\\b\\c.txt')).toBe('c.txt')
    expect(safeFileName('a\u0000b:c')).toBe('a_b_c')
    expect(safeFileName('')).toBe('anhang')
    expect(safeFileName('/')).toBe('anhang')
  })
  it('cleanMeta: files travels along checked, files_local stays local', () => {
    const meta = JSON.stringify({ author: 'a', files: [{ ...good, z: 1 }], files_local: [{ b: BLOB, path: '/x', name: 'y' }], streaming: false })
    expect(JSON.parse(cleanMeta(meta))).toEqual({ author: 'a', files: [good] })
    expect(JSON.parse(cleanMeta(JSON.stringify({ files: [] })))).toEqual({})
  })
  it('display: fetched files replace the file attachments from the text, context stays', () => {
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

describe('What would be uploaded', () => {
  it('only copies in the attachment folder – no files next to it, no links out of the folder', async () => {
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
    // thread message (not from the user) with a real copy: does not go either
    const real = join(dir, 'echt.txt')
    writeFileSync(real, 'ok')
    d.repo.addMessage({ projectId: p.id, role: 'thread', content: joinAttachments('y', [{ kind: 'file', path: real }]) })
    const api = (): SyncClient => {
      throw new Error('kein Netz erwartet')
    }
    // received foreign message (other author or without a valid author) with a reference to a real copy: never upload
    d.repo.setSetting('sync.account', { id: 'acc_ich' })
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('fremd', [{ kind: 'file', path: real }]), meta: { author: 'acc_fremd' } })
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('unklar', [{ kind: 'file', path: real }]), meta: { author_unknown: true } })
    const fs = new FileSync({ repo: d.repo, dataDir: d.dataDir, api, emit: () => undefined, emitMessage: () => undefined })
    await fs.uploadFor('obj', p.id)
    expect(d.repo.db.prepare('SELECT COUNT(*) AS n FROM sync_files').get()).toEqual({ n: 0 })
    // counter-check: a real copy in a message of the user would be uploaded (here it fails due to the missing network)
    d.repo.addMessage({ projectId: p.id, role: 'user', content: joinAttachments('z', [{ kind: 'file', path: real }]) })
    await fs.uploadFor('obj', p.id)
    expect(d.repo.db.prepare('SELECT path, state, error FROM sync_files').all()).toEqual([{ path: real, state: 'failed', error: 'kein Netz erwartet' }])
  })
})
