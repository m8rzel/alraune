// Whiteboard: Anlegen mit automatischer Anordnung, Bereiche mit Inhalt, Verbinder, Ändern/Entfernen, Suche, Vorschau.
import { describe, expect, it } from 'vitest'
import type { DesignNote } from '../src/shared/api/hub'
import { applyWhiteboardOps, whiteboardReadText, WhiteboardError } from '../src/shared/whiteboard-ops'
import { connectorLine, insideFrame, layoutItems, noteRect, searchNotes, whiteboardHtml } from '../src/shared/whiteboard'

const overlap = (a: DesignNote, b: DesignNote) => {
  const r = noteRect(a)!
  const s = noteRect(b)!
  return r.x < s.x + s.w && s.x < r.x + r.w && r.y < s.y + s.h && s.y < r.y + r.h
}

describe('Whiteboard', () => {
  it('legt Bereiche mit Notizen ohne Koordinaten an: Notizen liegen im Bereich, nichts überlappt', () => {
    const { notes, added } = applyWhiteboardOps([], {
      add: [
        { id: 'wege', kind: 'frame', text: 'Wege', color: 'blue' },
        { id: 'tools', kind: 'frame', text: 'Frameworks' },
        { kind: 'note', text: 'Baukasten (Wix, Squarespace)', frame: 'wege' },
        { kind: 'note', text: 'CMS (WordPress)', frame: 'wege', color: 'green' },
        { kind: 'note', text: 'Selbst programmieren', frame: 'wege' },
        { kind: 'note', text: 'Next.js', frame: 'tools' },
        { kind: 'note', text: 'Astro', frame: 'tools' }
      ]
    })
    expect(added).toHaveLength(7)
    const frames = notes.filter((n) => n.kind === 'frame')
    const wege = frames.find((f) => f.id === 'wege')!
    const tools = frames.find((f) => f.id === 'tools')!
    expect(insideFrame(wege, notes)).toHaveLength(3)
    expect(insideFrame(tools, notes)).toHaveLength(2)
    expect(overlap(wege, tools)).toBe(false)
    const plain = notes.filter((n) => n.kind === 'note')
    for (const a of plain) for (const b of plain) if (a !== b) expect(overlap(a, b)).toBe(false)
    expect(wege.color).toBe('blue')
  })

  it('Verbinder verbinden Elemente; Baum-Anordnung setzt Kinder unter die Wurzel', () => {
    const { notes } = applyWhiteboardOps([], {
      layout: 'tree',
      add: [
        { id: 'ziel', kind: 'note', text: 'Website' },
        { id: 'a', kind: 'note', text: 'Baukasten' },
        { id: 'b', kind: 'note', text: 'CMS' },
        { kind: 'connector', from: 'ziel', to: 'a', text: 'schnell' },
        { kind: 'connector', from: 'ziel', to: 'b' }
      ]
    })
    const get = (id: string) => notes.find((n) => n.id === id)!
    expect(get('a').y).toBeGreaterThan(get('ziel').y)
    expect(get('b').y).toBe(get('a').y)
    expect(get('a').x).toBeLessThan(get('b').x)
    expect(notes.filter((n) => n.kind === 'connector')).toHaveLength(2)
  })

  it('lehnt Verbinder ins Leere, falsche Farben und doppelte IDs ab', () => {
    expect(() => applyWhiteboardOps([], { add: [{ kind: 'connector', from: 'x', to: 'y' }] })).toThrow(WhiteboardError)
    expect(() => applyWhiteboardOps([], { add: [{ kind: 'note', text: 'a', color: 'cyan' as never }] })).toThrow(/color/)
    const { notes } = applyWhiteboardOps([], { add: [{ id: 'a', kind: 'note', text: 'a' }] })
    expect(() => applyWhiteboardOps(notes, { add: [{ id: 'a', kind: 'note', text: 'b' }] })).toThrow(/already taken/)
  })

  it('Entfernen nimmt Verbinder mit; Verschieben eines Bereichs nimmt den Inhalt mit', () => {
    const start = applyWhiteboardOps([], {
      add: [
        { id: 'f', kind: 'frame', text: 'F' },
        { id: 'a', kind: 'note', text: 'A', frame: 'f' },
        { id: 'b', kind: 'note', text: 'B' },
        { id: 'c', kind: 'connector', from: 'a', to: 'b' }
      ]
    }).notes
    const a0 = start.find((n) => n.id === 'a')!
    const moved = applyWhiteboardOps(start, { update: [{ id: 'f', x: 5000, y: 3000 }] }).notes
    const f1 = moved.find((n) => n.id === 'f')!
    const a1 = moved.find((n) => n.id === 'a')!
    expect(a1.x - f1.x).toBe(a0.x - start.find((n) => n.id === 'f')!.x)
    const removed = applyWhiteboardOps(moved, { remove: ['b'] }).notes
    expect(removed.some((n) => n.id === 'c')).toBe(false)
  })

  it('Anordnen, Suche, Lesen und statische Vorschau', () => {
    const { notes } = applyWhiteboardOps([], { add: [1, 2, 3, 4].map((i) => ({ id: `n${i}`, kind: 'note' as const, text: `Punkt ${i}` })) })
    const row = applyWhiteboardOps(notes, { arrange: { ids: ['n1', 'n2', 'n3', 'n4'], layout: 'row' } }).notes
    expect(new Set(row.map((n) => n.y)).size).toBe(1)
    expect(searchNotes(row, 'punkt 3')).toEqual(['n3'])
    const text = whiteboardReadText('Test', 'art_x', 2, row)
    expect(text).toContain('n3 · Note')
    const html = whiteboardHtml('Test <b>', row)
    expect(html).not.toContain('<script')
    expect(html).toContain('Test &lt;b&gt;')
    expect(html).toContain('Punkt 4')
  })

  it('Linie eines Verbinders beginnt und endet am Rand', () => {
    const l = connectorLine({ x: 0, y: 0, w: 100, h: 100 }, { x: 300, y: 0, w: 100, h: 100 })
    expect(l).toMatchObject({ x1: 100, y1: 50, x2: 300, y2: 50 })
    const grid = layoutItems([{ id: 'a', w: 100, h: 50 }, { id: 'b', w: 100, h: 80 }, { id: 'c', w: 100, h: 50 }], 'grid', { x: 0, y: 0 }, [], 2)
    expect(grid.get('c')!.y).toBe(120)
  })
})
