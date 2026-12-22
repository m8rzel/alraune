// Anzeige der Anhang-Übertragungen: Zustände in Worten, Prozent, Größen, verständliche Gründe, was an einer Nachricht
// steht (Fortschritt, Platzhalter, keine fremden Pfade), Auswahl der Zeilen im Hauptprozess und Speicher-Aufteilung im Abo.
import { rmSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import type { SyncTransfer } from '@shared/api/sync'
import type { MessageAttachment } from '@shared/attachments'
import { bytesText, DONE_VISIBLE_MS, messageFileView, transferPercent, transferReason, transfersBusy, transferStatus } from '@shared/transfers'
import { FileSync } from '../src/main/sync/files'
import { storageSplit } from '../src/renderer/src/components/share/shareModel'
import { makeDevice, tempRoot } from './handoff-fixture'

const MB = 1000 * 1000
const NOW = Date.parse('2026-12-18T12:00:00.000Z')
const t = (over: Partial<SyncTransfer>): SyncTransfer => ({
  id: 'blob-aaaaaaaaaaaaaaaa',
  direction: 'up',
  projectId: 'p1',
  messageId: 'm1',
  name: 'bericht.pdf',
  size: 12 * MB,
  done: 0,
  state: 'pending',
  error: null,
  updatedAt: new Date(NOW).toISOString(),
  ...over
})

describe('Zustand, Prozent, Größen', () => {
  it('Prozent: abgerundet, begrenzt, fertig = 100, leere Datei', () => {
    expect(transferPercent({ done: 0, size: 10, state: 'running' })).toBe(0)
    expect(transferPercent({ done: 4.2 * MB, size: 10 * MB, state: 'running' })).toBe(42)
    expect(transferPercent({ done: 9.999 * MB, size: 10 * MB, state: 'running' })).toBe(99)
    expect(transferPercent({ done: 20, size: 10, state: 'running' })).toBe(100)
    expect(transferPercent({ done: 0, size: 0, state: 'running' })).toBe(0)
    expect(transferPercent({ done: 0, size: 0, state: 'done' })).toBe(100)
  })

  it('Größen auf Deutsch, 1000er-Stufen wie auf der Abo-Seite', () => {
    expect(bytesText(0)).toBe('0 Byte')
    expect(bytesText(999)).toBe('999 Byte')
    expect(bytesText(1500)).toBe('1,5 KB')
    expect(bytesText(12 * MB)).toBe('12 MB')
    expect(bytesText(3.25 * MB)).toBe('3,3 MB')
    expect(bytesText(-5)).toBe('0 Byte')
  })

  it('jeder Zustand: Text, Balken und erlaubte Knöpfe', () => {
    expect(transferStatus(t({ state: 'pending' }))).toMatchObject({ label: 'Wartet', percent: null, canCancel: true, canRetry: false })
    expect(transferStatus(t({ state: 'pending', done: 4 * MB })).detail).toBe('4 MB von 12 MB – geht beim nächsten Abgleich weiter')
    expect(transferStatus(t({ state: 'running', done: 3 * MB }))).toMatchObject({ label: 'Lädt hoch · 25 %', detail: '3 MB von 12 MB', tone: 'active', percent: 25, canCancel: true })
    expect(transferStatus(t({ state: 'running', direction: 'down', done: 6 * MB })).label).toBe('Lädt herunter · 50 %')
    expect(transferStatus(t({ state: 'running', done: 12 * MB })).label).toBe('Wird geprüft')
    expect(transferStatus(t({ state: 'done' }))).toMatchObject({ label: 'Hochgeladen', tone: 'ok', canCancel: false, canRetry: false })
    expect(transferStatus(t({ state: 'done', direction: 'down' })).label).toBe('Geholt')
    expect(transferStatus(t({ state: 'cancelled' }))).toMatchObject({ label: 'Abgebrochen', canCancel: false, canRetry: true })
    expect(transferStatus(t({ state: 'failed', error: 'Prüfsumme der Datei stimmt nicht' }))).toMatchObject({
      label: 'Fehlgeschlagen',
      tone: 'danger',
      canRetry: true,
      detail: 'Die Datei kam beschädigt oder verändert an und wurde nicht übernommen.'
    })
    expect(transferStatus(t({ state: 'skipped', error: 'Zu groß für den Abgleich (über 41 GB)' }))).toMatchObject({ canCancel: false, canRetry: false, detail: 'Die Datei ist zu groß für den Abgleich (über 41 GB).' })
    // keine feste Grenze der App mehr: nirgends „30 MB“
    expect(transferStatus(t({ state: 'skipped', error: 'Zu groß für den Abgleich' })).detail).toBe('Die Datei ist zu groß für den Abgleich.')
    expect(transfersBusy([t({ state: 'failed' }), t({ state: 'done' })])).toBe(false)
    expect(transfersBusy([t({ state: 'failed' }), t({ state: 'running' })])).toBe(true)
  })

  it('Grenze der Stufe (gehostet): verständlich, ohne Fachwörter, mit dem Weg zum Abo', () => {
    const r = transferReason('Free erlaubt Dateien bis 100 MB – Upgrade unter Abo')
    expect(r).toBe('Die Datei ist größer, als das Abo erlaubt (bis 100 MB je Datei). Größere Dateien gibt es unter Einstellungen → Abo.')
    expect(r).not.toMatch(/blob|chiffrat|413|402|limit|upload/i)
    expect(transferReason('Team erlaubt Dateien bis 1.5 GB – Upgrade unter Abo')).toMatch(/bis 1.5 GB je Datei/)
    // eigener Server mit gesetzter Grenze (BLOB_MAX_BYTES)
    expect(transferReason('Datei ist zu groß (höchstens 500 MB)')).toBe('Die Datei ist zu groß für den Abgleich (höchstens 500 MB).')
  })

  it('Gründe für Nicht-Techniker statt Rohtext', () => {
    expect(transferReason('Speicherkontingent ist erschöpft – die Datei passt nicht mehr hinein')).toMatch(/Speicher beim Server ist voll/)
    expect(transferReason('Speicherkontingent ist erschöpft – der Bereich kann nicht weiter wachsen')).not.toMatch(/Abo/)
    expect(transferReason('Free erlaubt 1 GB Speicher – Upgrade unter Abo')).toMatch(/Passt nicht mehr/)
    expect(transferReason('Server nicht erreichbar')).toBe('Keine Verbindung zum Server.')
    expect(transferReason('fetch failed')).toBe('Keine Verbindung zum Server.')
    expect(transferReason('Teil lässt sich nicht entschlüsseln (falscher Schlüssel oder verändert)')).toMatch(/beschädigt/)
    expect(transferReason('Datei fehlt oder hat sich geändert')).toMatch(/verschoben, gelöscht oder verändert/)
    expect(transferReason('Datei hat sich während des Hochladens geändert')).toMatch(/verändert/)
    expect(transferReason(null)).toBe('Unbekannter Fehler')
    expect(transferReason('  ')).toBe('Unbekannter Fehler')
    expect(transferReason('Etwas Eigenes')).toBe('Etwas Eigenes')
    expect(transferReason('x'.repeat(400))).toHaveLength(158)
  })
})

describe('An der Nachricht', () => {
  const B1 = 'AAAAAAAAAAAAAAAAAAAAAA'
  const B2 = 'BBBBBBBBBBBBBBBBBBBBBB'
  const ref = (b: string, n: string, s = 5 * MB) => ({ b, k: 'k'.repeat(43), n, s, h: 'a'.repeat(64), p: 4 * 1024 * 1024 })
  const fromText: MessageAttachment[] = [
    { kind: 'file', path: '/Users/test/anderes-geraet/a.pdf', name: 'a.pdf' },
    { kind: 'doc', label: 'Notiz', content: 'Text' }
  ]

  it('eigener Upload: Kacheln bleiben, Zeile mit Fortschritt; fertig nur kurz sichtbar', () => {
    const rows = [t({ id: B1, messageId: 'm1', state: 'running', done: 1 * MB, size: 5 * MB }), t({ id: B2, messageId: 'other' })]
    const v = messageFileView({}, fromText, 'm1', rows, NOW)
    expect(v.attachments).toBe(fromText)
    expect(v.items).toEqual([{ id: B1, name: 'bericht.pdf', size: 5 * MB, transfer: rows[0] }])
    const done = t({ id: B1, state: 'done', updatedAt: new Date(NOW - 5000).toISOString() })
    expect(messageFileView({ files: [ref(B1, 'a.pdf')] }, fromText, 'm1', [done], NOW).items).toHaveLength(1)
    expect(messageFileView({ files: [ref(B1, 'a.pdf')] }, fromText, 'm1', [done], NOW + DONE_VISIBLE_MS).items).toHaveLength(0)
    // eigener Upload heißt: Pfade im Text gehören zu diesem Gerät und bleiben Kacheln
    expect(messageFileView({ files: [ref(B1, 'a.pdf')] }, fromText, 'm1', [done], NOW + DONE_VISIBLE_MS).attachments).toBe(fromText)
  })

  it('eigenes Bild mit Vorschau: keine Zeile darunter, außer es klappt nicht', () => {
    const list: MessageAttachment[] = [
      { kind: 'image', path: '/Users/test/data/attachments/image.png', name: 'image.png' },
      { kind: 'file', path: '/Users/test/data/attachments/a.pdf', name: 'a.pdf' }
    ]
    const img = (state: SyncTransfer['state']) => t({ id: B1, name: 'image.png', state })
    const items = (...rows: SyncTransfer[]) => messageFileView({}, list, 'm1', rows, NOW).items.map((i) => i.name)
    for (const state of ['pending', 'running', 'done'] as const) expect(items(img(state))).toEqual([])
    for (const state of ['failed', 'cancelled', 'skipped'] as const) expect(items(img(state))).toEqual(['image.png'])
    // andere Dateien behalten ihre Zeile
    expect(items(img('done'), t({ id: B2, name: 'a.pdf', state: 'done' }))).toEqual(['a.pdf'])
  })

  it('von anderswo: Platzhalter „wird geholt“, laufendes Holen, keine Pfade des anderen Geräts', () => {
    const meta = { files: [ref(B1, 'a.pdf'), ref(B2, 'b.png', 2 * MB)] }
    const v = messageFileView(meta, fromText, 'm1', [], NOW)
    expect(v.attachments).toEqual([{ kind: 'doc', label: 'Notiz', content: 'Text' }])
    expect(v.items).toEqual([
      { id: B1, name: 'a.pdf', size: 5 * MB, transfer: null },
      { id: B2, name: 'b.png', size: 2 * MB, transfer: null }
    ])
    const down = t({ id: B2, direction: 'down', state: 'running', done: MB })
    expect(messageFileView(meta, fromText, 'm1', [down], NOW).items[1].transfer).toBe(down)
    // eine geholte Datei ist Kachel (aus files_local), keine Zeile mehr
    const local = { ...meta, files_local: [{ b: B1, path: '/Users/test/data/attachments/p1/sync/x/a.pdf', name: 'a.pdf' }] }
    const shown: MessageAttachment[] = [{ kind: 'file', path: '/Users/test/data/attachments/p1/sync/x/a.pdf', name: 'a.pdf' }]
    const v2 = messageFileView(local, shown, 'm1', [down], NOW)
    expect(v2.attachments).toEqual(shown)
    expect(v2.items.map((i) => i.id)).toEqual([B2])
  })

  it('Fehlgeschlagenes Holen bleibt mit Grund stehen; ungültige Verweise werden ignoriert', () => {
    const failed = t({ id: B1, direction: 'down', state: 'failed', error: 'Prüfsumme der Datei stimmt nicht', updatedAt: '2020-01-01T00:00:00.000Z' })
    const v = messageFileView({ files: [ref(B1, 'a.pdf'), { b: '../x', n: 'böse' }] }, [], 'm1', [failed], NOW)
    expect(v.items).toEqual([{ id: B1, name: 'a.pdf', size: 5 * MB, transfer: failed }])
  })
})

describe('Hauptprozess: welche Zeilen die Oberfläche bekommt', () => {
  const root = tempRoot()
  afterAll(() => rmSync(root, { recursive: true, force: true }))

  it('Standard ohne Erledigte, recent mit kürzlich Erledigten, projectId mit allen des Projekts', () => {
    const d = makeDevice(root, 'a')
    const fs = new FileSync({ repo: d.repo, dataDir: d.dataDir, api: () => { throw new Error('kein Netz im Test') }, emit: () => {}, emitMessage: () => {} })
    const ins = d.repo.db.prepare(
      'INSERT INTO sync_files (blob_id, direction, project_id, message_id, path, name, size, sha256, file_key, part_size, parts, done_parts, state, error, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    )
    const now = new Date().toISOString()
    const old = new Date(Date.now() - 60 * 60_000).toISOString()
    ins.run('wait', 'up', 'p1', 'm1', '/x/a', 'a.bin', 10 * MB, '', 'k', 4 * 1024 * 1024, 3, 1, 'pending', null, now)
    ins.run('fresh', 'up', 'p1', 'm1', '/x/b', 'b.bin', 3 * MB, '', 'k', 4 * 1024 * 1024, 1, 1, 'done', null, now)
    ins.run('stale', 'down', 'p1', 'm2', '/x/c', 'c.bin', 3 * MB, '', 'k', 4 * 1024 * 1024, 1, 1, 'done', null, old)
    ins.run('other', 'down', 'p2', 'm3', '/x/d', 'd.bin', 1 * MB, '', 'k', 4 * 1024 * 1024, 1, 0, 'failed', 'Prüfsumme der Datei stimmt nicht', now)
    expect(fs.list().map((r) => r.id).sort()).toEqual(['other', 'wait'])
    expect(fs.list({ recent: true }).map((r) => r.id).sort()).toEqual(['fresh', 'other', 'wait'])
    expect(fs.list({ projectId: 'p1' }).map((r) => r.id).sort()).toEqual(['fresh', 'stale', 'wait'])
    const wait = fs.list().find((r) => r.id === 'wait')!
    // Fortschritt in ganzen Teilen, fertige zählen voll
    expect(wait).toMatchObject({ done: 4 * 1024 * 1024, state: 'pending', updatedAt: now })
    expect(fs.list({ recent: true }).find((r) => r.id === 'fresh')).toMatchObject({ state: 'done', done: 3 * MB })
  })
})

describe('Abo-Seite: Speicher aufgeteilt', () => {
  it('Anteile an der Grenze, ohne Grenze zueinander, ältere Server ohne Aufteilung', () => {
    expect(storageSplit({ storageBytes: 300, storageLogBytes: 100, storageFileBytes: 200 }, 1000)).toEqual({
      total: 300,
      percent: 30,
      split: { logBytes: 100, fileBytes: 200, logPercent: 10, filePercent: 20 }
    })
    expect(storageSplit({ storageBytes: 400, storageLogBytes: 100, storageFileBytes: 300 }, null).split).toMatchObject({ logPercent: 25, filePercent: 75 })
    expect(storageSplit({ storageBytes: 0, storageLogBytes: 0, storageFileBytes: 0 }, null).split).toMatchObject({ logPercent: 0, filePercent: 0 })
    // über der Grenze (nach Herabstufen): Balken voll, nie über 100 %
    const over = storageSplit({ storageBytes: 1500, storageLogBytes: 600, storageFileBytes: 900 }, 1000)
    expect(over.percent).toBe(100)
    expect(over.split!.logPercent + over.split!.filePercent).toBe(100)
    expect(storageSplit({ storageBytes: 5 }, 10)).toEqual({ total: 5, percent: 50, split: null })
  })
})
