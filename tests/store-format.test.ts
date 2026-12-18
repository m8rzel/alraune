// „Nur Speicher“: Segment-Format, Signaturen, Hash-Kette und Leser-Verhalten gegen Manipulation (verändern, weglassen,
// zurückspielen, umsortieren), halb geschriebene Dateien, Konfliktkopien und iCloud-Platzhalter.
import { mkdtempSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync, copyFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { certifyDevice, createDeviceKeys, createRecovery, deriveIdentity, privateSpaceOf, type Identity } from '@protocol'
import { folderBackend, checkKey } from '../src/main/sync/storage/backend'
import { GENESIS, decodeSegment, deviceIdOf, encodeSegment, isConflictCopy, segPath, storeKeyOf, STORE_DIR } from '../src/main/sync/storage/format'
import { DeviceStore, START, type LocalDevice } from '../src/main/sync/storage/store'
import { signV4 } from '../src/main/sync/storage/s3'

async function identity(): Promise<Identity> {
  return deriveIdentity((await createRecovery()).entropy)
}

async function device(id: Identity, store: DeviceStore, name: string): Promise<LocalDevice> {
  const k = await createDeviceKeys()
  const me = { id: await deviceIdOf(k.signPublic), signPublic: k.signPublic, signSecret: k.signSecret }
  await store.register(me, await certifyDevice(id, k.signPublic, name))
  return me
}

async function setup(): Promise<{ root: string; id: Identity; store: DeviceStore; key: Uint8Array }> {
  const root = mkdtempSync(join(tmpdir(), 'alraune-store-'))
  const id = await identity()
  const b = folderBackend(root)
  const info = await DeviceStore.create(b, (await privateSpaceOf(id)).key)
  const key = await storeKeyOf((await privateSpaceOf(id)).key, info.store)
  return { root, id, key, store: new DeviceStore(b, key, id.signPublic) }
}

/** Liest alle Segmente von `writer` aus Sicht eines anderen Geräts; Inhalte in der gelesenen Reihenfolge */
async function readAll(store: DeviceStore, writer: string, pos = START): Promise<{ got: string[]; status: string; pos: typeof START }> {
  const peer = (await store.peers()).find((p) => p.dev === writer)!
  const got: string[] = []
  const r = await store.pull<{ n: string }>(peer, pos, async (p) => void got.push(p.n), () => undefined)
  return { got, status: r.status, pos: r.pos }
}

describe('Segment-Format', () => {
  it('rundet, erkennt Verändern, falschen Platz, fremde Schlüssel, Kette und halbe Dateien', async () => {
    const k = await createDeviceKeys()
    const other = await createDeviceKeys()
    const storeKey = new Uint8Array(32).fill(7)
    const dev = await deviceIdOf(k.signPublic)
    const seg = await encodeSegment({ t: 'seg', dev, seq: 1, prev: GENESIS, payload: { n: 'eins' }, storeKey, signSecret: k.signSecret })
    const want = { t: 'seg' as const, dev, seq: 1, prev: GENESIS, storeKey, signPublic: k.signPublic }
    const ok = await decodeSegment<{ n: string }>(seg.bytes, want)
    expect(ok).toMatchObject({ ok: true, payload: { n: 'eins' }, hash: seg.hash })
    // Klartext steht nicht in der Datei
    expect(Buffer.from(seg.bytes).toString()).not.toContain('eins')

    const j = JSON.parse(Buffer.from(seg.bytes).toString())
    const mut = (f: (x: typeof j) => void) => {
      const c = JSON.parse(JSON.stringify(j))
      f(c)
      return new Uint8Array(Buffer.from(JSON.stringify(c)))
    }
    // Chiffrat verändert → Signatur passt nicht
    expect(await decodeSegment(mut((c) => (c.ct = c.ct.slice(0, -2) + (c.ct.endsWith('A') ? 'BB' : 'AA'))), want)).toEqual({ ok: false, reason: 'invalid' })
    // Nummer im Kopf umgeschrieben → Signatur passt nicht
    expect(await decodeSegment(mut((c) => (c.seq = 2)), { ...want, seq: 2 })).toEqual({ ok: false, reason: 'invalid' })
    // echtes Segment an falschem Platz (zurückgespielt/umsortiert)
    expect(await decodeSegment(seg.bytes, { ...want, seq: 2 })).toEqual({ ok: false, reason: 'seq' })
    // falscher Vorgänger (etwas dazwischen weggelassen)
    expect(await decodeSegment(seg.bytes, { ...want, prev: 'x'.repeat(43) })).toEqual({ ok: false, reason: 'chain' })
    // Schlüssel eines anderen Geräts
    expect(await decodeSegment(seg.bytes, { ...want, signPublic: other.signPublic })).toEqual({ ok: false, reason: 'invalid' })
    // halb geschrieben / leer
    expect(await decodeSegment(seg.bytes.subarray(0, seg.bytes.length - 20), want)).toEqual({ ok: false, reason: 'incomplete' })
    expect(await decodeSegment(new Uint8Array(), want)).toEqual({ ok: false, reason: 'incomplete' })
    // falscher Speicher-Schlüssel: Signatur ok, Inhalt nicht zu öffnen
    expect(await decodeSegment(seg.bytes, { ...want, storeKey: new Uint8Array(32).fill(8) })).toEqual({ ok: false, reason: 'invalid' })
  })

  it('Konfliktkopien und sichere Pfade', () => {
    for (const n of ['000000000001 (1).seg', '000000000001 2.seg', 'manifest (conflicted copy 2026-12-18).json', 'read (Konflikt 1).json', 'manifest 2.json']) expect(isConflictCopy(n)).toBe(true)
    for (const n of ['000000000001.seg', '000000000004.snap', 'manifest.json', 'read.json', 'device.json', 'seg/']) expect(isConflictCopy(n)).toBe(false)
    expect(() => checkKey('a/../b')).toThrow()
    expect(() => checkKey('/abs')).toThrow()
    expect(() => checkKey('a/b\\c')).toThrow()
    expect(() => checkKey('a//b')).toThrow()
    expect(() => checkKey(`${STORE_DIR}/devices/dABC/seg/000000000001.seg`)).not.toThrow()
  })
})

describe('S3-Signatur', () => {
  it('rechnet wie die geprüfte Server-Umsetzung (AWS-Beispielwerte dort im Test)', async () => {
    // dynamisch: server/ hat eigene Typ-Einstellungen und gehört nicht in den Typcheck der App
    const serverBlob = '../server/src/' + 'blob'
    const { signV4: serverSign } = (await import(/* @vite-ignore */ serverBlob)) as { signV4: typeof signV4 }
    const input = {
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/?list-type=2&prefix=a%2Fb%2F&delimiter=%2F'),
      headers: { 'x-amz-content-sha256': 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855', 'x-amz-date': '20130524T000000Z' },
      payloadHash: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      date: new Date('2013-05-24T00:00:00Z'),
      region: 'us-east-1',
      accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY'
    }
    expect(signV4(input)).toEqual(serverSign(input))
  })
})

describe('Geräte-Log im Ordner', () => {
  it('liest der Reihe nach; erkennt Weglassen, Umsortieren, Zurückspielen, Austauschen', async () => {
    const { root, id, store } = await setup()
    const a = await device(id, store, 'Gerät A')
    const b = await device(id, store, 'Gerät B')
    let pos = START
    for (const n of ['1', '2', '3']) pos = await store.append(a, pos, { n }, null)
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1', '2', '3'], status: 'ok', pos: { seq: 3 } })

    const p = (seq: number) => join(root, ...segPath(a.id, seq).split('/'))
    const keep = (seq: number) => readFileSync(p(seq))

    // Weglassen: Segment 2 fehlt → nur bis 1, wartet (nie 3 ohne 2)
    const s2 = keep(2)
    renameSync(p(2), p(2) + '.weg')
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1'], status: 'pending', pos: { seq: 1 } })
    renameSync(p(2) + '.weg', p(2))

    // Umsortieren: 2 und 3 vertauscht → Nummer passt nicht zum Platz
    const s3 = keep(3)
    writeFileSync(p(2), s3)
    writeFileSync(p(3), s2)
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1'], status: 'invalid' })
    writeFileSync(p(2), s2)
    writeFileSync(p(3), s3)

    // Austauschen: ein gültig signiertes Segment aus einer anderen Kette an Stelle 2 (gleiche Nummer, anderer Vorgänger)
    const fork = await encodeSegment({ t: 'seg', dev: a.id, seq: 2, prev: 'y'.repeat(43), payload: { n: 'fremd' }, storeKey: (store as unknown as { storeKey: Uint8Array }).storeKey, signSecret: a.signSecret })
    writeFileSync(p(2), fork.bytes)
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1'], status: 'invalid' })
    writeFileSync(p(2), s2)

    // Zweite Kette unter derselben Kennung (kopierter Datenordner): gültig signiertes Segment 3 mit richtigem Vorgänger,
    // aber nicht das, das im signierten Manifest steht → fällt am Manifest-Kettenwert auf
    const h2 = await readAllPos(store, a.id, 2)
    const twin = await encodeSegment({ t: 'seg', dev: a.id, seq: 3, prev: h2, payload: { n: 'zwilling' }, storeKey: (store as unknown as { storeKey: Uint8Array }).storeKey, signSecret: a.signSecret })
    writeFileSync(p(3), twin.bytes)
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1', '2'], status: 'invalid' })
    writeFileSync(p(3), s3)

    // Zurückspielen: Leser kennt schon 3, das Manifest wird auf einen älteren Stand zurückgesetzt
    const read = await readAll(store, a.id)
    const manifest = join(root, STORE_DIR, 'devices', a.id, 'manifest.json')
    const m3 = readFileSync(manifest)
    pos = await store.append(a, read.pos, { n: '4' }, null)
    const m4 = readFileSync(manifest)
    writeFileSync(manifest, m3)
    const after4 = await readAll(store, a.id, { seq: 4, hash: pos.hash })
    expect(after4.status).toBe('rollback')
    expect(after4.got).toEqual([])
    writeFileSync(manifest, m4)

    // Manifest eines anderen eigenen Geräts unter A abgelegt: Signatur passt nicht → A gilt als „noch nicht da“
    await store.append(b, START, { n: 'b1' }, null)
    writeFileSync(manifest, readFileSync(join(root, STORE_DIR, 'devices', b.id, 'manifest.json')))
    expect(await readAll(store, a.id)).toMatchObject({ got: [], status: 'pending' })
    writeFileSync(manifest, m4)
  })

  it('halb geschriebene Datei, iCloud-Platzhalter und Konfliktkopien', async () => {
    const { root, id, store } = await setup()
    const a = await device(id, store, 'A')
    let pos = START
    for (const n of ['1', '2']) pos = await store.append(a, pos, { n }, null)
    const p2 = join(root, ...segPath(a.id, 2).split('/'))
    const full = readFileSync(p2)
    // halb angekommen (Cloud-Ordner synchronisiert noch)
    writeFileSync(p2, full.subarray(0, Math.floor(full.length / 2)))
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1'], status: 'pending' })
    // nur als iCloud-Platzhalter da
    const dir = join(root, STORE_DIR, 'devices', a.id, 'seg')
    renameSync(p2, join(dir, `.${'000000000002'}.seg.icloud`))
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1'], status: 'pending' })
    renameSync(join(dir, '.000000000002.seg.icloud'), p2)
    writeFileSync(p2, full)
    // Konfliktkopie daneben: wird beim Lesen ignoriert, beim Aufräumen im eigenen Ordner entfernt
    copyFileSync(p2, join(dir, '000000000002 (1).seg'))
    writeFileSync(join(dir, '000000000003 (conflicted copy).seg'), 'kaputt')
    expect(await readAll(store, a.id)).toMatchObject({ got: ['1', '2'], status: 'ok' })
    expect(await store.cleanupConflicts(a)).toBe(2)
    expect(readdirSync(dir).sort()).toEqual(['000000000001.seg', '000000000002.seg'])
  })

  it('Verdichten: Momentaufnahme ersetzt Segmente erst, wenn alle bekannten Geräte sie gelesen haben', async () => {
    const { root, id, store } = await setup()
    const a = await device(id, store, 'A')
    const b = await device(id, store, 'B')
    let pos = START
    for (const n of ['1', '2', '3']) pos = await store.append(a, pos, { n }, null)
    const snap = await store.snapshot(a, pos, { n: 'alles bis 3' })
    const h2 = await readAllPos(store, a.id, 2)
    // B hat noch nichts gelesen: nichts wird gelöscht
    expect(await store.prune(a, snap, await store.peers())).toBe(0)
    // B liest bis 2 und meldet das
    await store.writeRead(b, { [a.id]: 2 })
    expect(await store.prune(a, snap, await store.peers())).toBe(2)
    expect(readdirSync(join(root, STORE_DIR, 'devices', a.id, 'seg'))).toEqual(['000000000003.seg'])
    // B liest weiter ab 2: Segment 3 ist noch da
    const fromB = await readAll(store, a.id, { seq: 2, hash: h2 })
    expect(fromB.got).toEqual(['3'])
    // Ein neues Gerät (C) ab Anfang: Segmente 1–2 sind weg → Momentaufnahme, dann 4
    pos = await store.append(a, pos, { n: '4' }, snap)
    const fromC = await readAll(store, a.id)
    expect(fromC).toMatchObject({ got: ['alles bis 3', '4'], status: 'ok', pos: { seq: 4 } })
  })

  it('wer nur den Ordner hat, liest nichts: keine Namen, keine Inhalte, keine Zertifikate im Klartext', async () => {
    const { root, id, store } = await setup()
    const a = await device(id, store, 'Laptop von Testperson')
    await store.append(a, START, { n: 'Geheimes Projekt Kranich' }, null)
    const all: string[] = []
    const walk = (d: string): void => {
      for (const n of readdirSync(d)) {
        const f = join(d, n)
        if (statSync(f).isDirectory()) walk(f)
        else all.push(readFileSync(f, 'utf8'))
      }
    }
    walk(root)
    const blob = all.join('\n')
    expect(blob).not.toContain('Kranich')
    expect(blob).not.toContain('Testperson')
    // eine andere Person (andere Wörter) kann weder Geräte noch Segmente öffnen
    const stranger = await identity()
    const key = await storeKeyOf((await privateSpaceOf(stranger)).key, JSON.parse(readFileSync(join(root, STORE_DIR, 'store.json'), 'utf8')).store)
    const foreign = new DeviceStore(folderBackend(root), key, stranger.signPublic)
    expect(await foreign.peers()).toEqual([])
  })
})

/** Kettenwert nach `seq` Segmenten (zum Weiterlesen ab einer Stelle) */
async function readAllPos(store: DeviceStore, writer: string, seq: number): Promise<string> {
  const peer = (await store.peers()).find((p) => p.dev === writer)!
  let hash = GENESIS
  await store.pull(peer, START, async () => undefined, (p) => {
    if (p.seq === seq) hash = p.hash
  }, seq)
  return hash
}

