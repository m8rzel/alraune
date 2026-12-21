// Große Whiteboards: Einlesen und Speichern verlieren nie Elemente (keine Obergrenze mehr), die Ausgabe an die Harness
// wird gekürzt mit Hinweis, und die Leinwand zeichnet nur, was im Ausschnitt liegt (reine Funktion cullNotes).
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import type { DesignNote } from '../src/shared/api/hub'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { changeDesign, readDesign } from '../src/main/hub/design'
import { createDesignForTool } from '../src/main/mcp/tools'
import { cullNotes, drawBounds } from '../src/shared/whiteboard'
import { READ_MAX_ITEMS, whiteboardReadText } from '../src/shared/whiteboard-ops'

let projectId: string
beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-wb-large-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Groß', path: '/tmp' }).id
  setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => { throw new Error('nicht erwartet') } })
})

/** Raster aus count Notizen (je 50 pro Zeile) plus Verbinder zwischen Nachbarn */
function grid(count: number, connectors = 0): DesignNote[] {
  const out: DesignNote[] = []
  for (let i = 0; i < count; i++) out.push({ id: `n-${i}`, group: null, kind: 'note', text: `Notiz ${i}`, x: (i % 50) * 300, y: Math.floor(i / 50) * 200, width: 240, height: 140 })
  for (let i = 0; i < connectors; i++) out.push({ id: `v-${i}`, group: null, kind: 'connector', text: '', x: 0, y: 0, width: 0, from: `n-${i}`, to: `n-${i + 1}` })
  return out
}

describe('Große Whiteboards', () => {
  it('legt 5000 Elemente an, liest sie ohne Fehler und speichert sie ohne Verlust erneut', () => {
    const notes = grid(4900, 100)
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Riesig', boards: [], mode: 'whiteboard', notes })
    const v1 = readDesign(art.id)
    expect(v1.manifest.notes).toHaveLength(5000)
    expect(v1.manifest.notes).toEqual(notes)

    // Rundlauf: geändert speichern, neu laden – alle Elemente bleiben, die Änderung ist drin
    const changed = v1.manifest.notes!.map((n) => (n.id === 'n-4899' ? { ...n, text: 'Zuletzt' } : n))
    changeDesign(art.id, { notes: changed }, 'Text geändert')
    const v2 = readDesign(art.id)
    expect(v2.version).toBe(2)
    expect(v2.manifest.notes).toHaveLength(5000)
    expect(v2.manifest.notes).toEqual(changed)
  })

  it('öffnet auch eine von Hand geschriebene design.json mit 20 000 Elementen', () => {
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Von Hand', boards: [], mode: 'whiteboard', notes: [] })
    const file = join(getCtx().dataDir, 'artifacts', dirname(art.path), 'design.json')
    const j = JSON.parse(readFileSync(file, 'utf8'))
    j.notes = grid(20_000)
    writeFileSync(file, JSON.stringify(j))
    expect(readDesign(art.id).manifest.notes).toHaveLength(20_000)
  })

  it('kürzt die Liste für die Harness mit Hinweis, statt Elemente zu verschweigen', () => {
    const text = whiteboardReadText('Riesig', 'a1', 1, grid(3000))
    expect(text).toContain('n-0 · Note')
    expect(text).not.toContain('n-2999 ·')
    expect(text).toContain(`Truncated: ${3000 - READ_MAX_ITEMS} of 3000`)
    expect(whiteboardReadText('Klein', 'a1', 1, grid(10))).not.toContain('Truncated')
  })
})

describe('cullNotes (nur Sichtbares zeichnen)', () => {
  const notes = grid(5000, 49)
  const view = { x: 0, y: 0, w: 1200, h: 800 }

  it('liefert nur Elemente im Ausschnitt plus Rand', () => {
    const ids = cullNotes(notes, view, { margin: 0 })
    // Spalten 0–3 (x < 1200), Zeilen 0–3 (y < 800): 16 Notizen, dazu Verbinder zwischen ihnen und zum Nachbarn
    const n = [...ids].filter((id) => id.startsWith('n-'))
    expect(n.sort()).toEqual(['n-0', 'n-1', 'n-2', 'n-3', 'n-50', 'n-51', 'n-52', 'n-53', 'n-100', 'n-101', 'n-102', 'n-103', 'n-150', 'n-151', 'n-152', 'n-153'].sort())
    expect(ids.has('v-0')).toBe(true) // n-0 → n-1, beide sichtbar
    expect(ids.has('v-3')).toBe(true) // n-3 → n-4: Hülle berührt den Ausschnitt
    expect(ids.has('v-20')).toBe(false)
    expect(cullNotes(notes, view).size).toBeGreaterThan(ids.size) // Standardrand: halber Ausschnitt je Seite
  })

  it('zeichnet gewählte bzw. gezogene Elemente und ihre Verbinder immer', () => {
    const ids = cullNotes(notes, view, { margin: 0, keep: new Set(['n-4999', 'n-30']) })
    expect(ids.has('n-4999')).toBe(true)
    expect(ids.has('v-30')).toBe(true) // Verbinder am gewählten Element
    expect(ids.has('v-29')).toBe(true)
  })

  it('folgt dem laufenden Ziehen über rectOf', () => {
    const moved = cullNotes(notes, view, { margin: 0, rectOf: (n) => (n.id === 'n-4000' ? { x: 10, y: 10, w: 240, h: 140 } : n.kind === 'connector' ? null : { x: n.x, y: n.y, w: n.width, h: n.height ?? 140 }) })
    expect(moved.has('n-4000')).toBe(true)
  })

  it('schätzt wachsende Notizzettel großzügig, damit langer Text nicht abgeschnitten verschwindet', () => {
    const long: DesignNote = { id: 'l', group: null, kind: 'note', text: 'x'.repeat(2000), x: 0, y: -3000, width: 240 }
    expect(drawBounds(long)!.h).toBeGreaterThan(1000)
    expect(cullNotes([long], { x: 0, y: -500, w: 400, h: 400 }, { margin: 0 }).has('l')).toBe(true)
  })

  it('bleibt bei 5000 Elementen schnell', () => {
    const t = performance.now()
    for (let i = 0; i < 20; i++) cullNotes(notes, { ...view, x: i * 100 })
    // großzügig, damit ein ausgelasteter Rechner nicht wackelt; gemessen sind es wenige Millisekunden
    expect((performance.now() - t) / 20).toBeLessThan(100)
  })
})
