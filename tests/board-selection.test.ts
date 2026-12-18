// Auswahl im Board über ein Neuladen hinweg (BoardEditor nach dem Zusammenführen): Kennung zuerst, sonst Pfad mit Tag.
import { describe, expect, it } from 'vitest'
import { captureSelection, nodeAt, pathOf, resolveSelection, type BoardNode } from '../src/renderer/src/components/hub/boardSelection'

// body
//   header#h (0)
//     h1#t (0.0)
//     p#s  (0.1)
//   main#m (1)
//     div#c1 (1.0)
//       button#b (1.0.0)
//     div#c2 (1.1)
const tree: BoardNode[] = [
  { id: 'h', tag: 'header', depth: 0 },
  { id: 't', tag: 'h1', depth: 1 },
  { id: 's', tag: 'p', depth: 1 },
  { id: 'm', tag: 'main', depth: 0 },
  { id: 'c1', tag: 'div', depth: 1 },
  { id: 'b', tag: 'button', depth: 2 },
  { id: 'c2', tag: 'div', depth: 1 }
]

describe('Board-Auswahl merken und wiederfinden', () => {
  it('Pfad je Element (Position unter Geschwistern samt Tag)', () => {
    expect(pathOf(tree, 'h')).toEqual([{ index: 0, tag: 'header' }])
    expect(pathOf(tree, 's')).toEqual([{ index: 0, tag: 'header' }, { index: 1, tag: 'p' }])
    expect(pathOf(tree, 'b')).toEqual([{ index: 1, tag: 'main' }, { index: 0, tag: 'div' }, { index: 0, tag: 'button' }])
    // Zähler je Ebene beginnen unter jedem Elternteil neu
    expect(pathOf(tree, 'c2')).toEqual([{ index: 1, tag: 'main' }, { index: 1, tag: 'div' }])
    expect(pathOf(tree, 'fehlt')).toBeNull()
    for (const n of tree) expect(nodeAt(tree, pathOf(tree, n.id)!)?.id).toBe(n.id)
  })

  it('gleiche Kennung nach dem Neuladen: dasselbe Element, auch wenn davor etwas eingefügt wurde', () => {
    const saved = captureSelection(tree, 'b', [])
    const merged: BoardNode[] = [{ id: 'neu', tag: 'nav', depth: 0 }, ...tree]
    expect(resolveSelection(merged, saved)).toEqual(['b'])
  })

  it('Kennung neu vergeben (z. B. von einem Skript erzeugt): über den Pfad, nur wenn die Tags passen', () => {
    const saved = captureSelection(tree, 'b', [])
    const renamed = tree.map((n) => (n.id === 'b' ? { ...n, id: 'e9' } : n))
    expect(resolveSelection(renamed, saved)).toEqual(['e9'])
    const otherTag = renamed.map((n) => (n.id === 'e9' ? { ...n, tag: 'a' } : n))
    expect(resolveSelection(otherTag, saved)).toEqual([])
  })

  it('gelöschtes Element: keine Auswahl; Seite (body) bleibt wählbar', () => {
    const saved = captureSelection(tree, 's', [])
    expect(resolveSelection(tree.filter((n) => n.id !== 's'), saved)).toEqual([])
    expect(resolveSelection(tree, captureSelection(tree, 'body', []))).toEqual(['body'])
    // Gelöscht, ein Geschwister mit gleichem Tag rückt an die Stelle: nicht stattdessen wählen
    expect(resolveSelection(tree.filter((n) => n.id !== 'c1' && n.id !== 'b'), captureSelection(tree, 'c1', []))).toEqual([])
    expect(captureSelection(tree, null, [])).toBeNull()
    expect(resolveSelection(tree, null)).toEqual([])
  })

  it('erst im Editor vergebene Kennungen (auto) verschieben sich beim Neuladen: nicht über die Kennung, sondern Text/Pfad', () => {
    // Vorher: h1=e1, p=e2 (nie gespeichert). Jemand fügt oben ein nav ein → nach dem Neuladen nav=e1, h1=e2, p=e3
    const before: BoardNode[] = [
      { id: 'e1', tag: 'h1', depth: 0, text: 'Willkommen', auto: true },
      { id: 'e2', tag: 'p', depth: 0, text: 'Einleitung', auto: true }
    ]
    const after: BoardNode[] = [
      { id: 'e1', tag: 'nav', depth: 0, text: 'Neu', auto: true },
      { id: 'e2', tag: 'h1', depth: 0, text: 'Willkommen (geändert)', auto: true },
      { id: 'e3', tag: 'p', depth: 0, text: 'Einleitung', auto: true }
    ]
    expect(resolveSelection(after, captureSelection(before, 'e2', []))).toEqual(['e3'])
    // h1 mit geändertem Text: Pfad zeigt auf nav (anderes Tag), Text passt nicht → lieber keine Auswahl als eine falsche
    expect(resolveSelection(after, captureSelection(before, 'e1', []))).toEqual([])
    // Mehrdeutiger Text: keine Auswahl
    const twice: BoardNode[] = [...after, { id: 'e4', tag: 'p', depth: 0, text: 'Einleitung', auto: true }]
    expect(resolveSelection([{ id: 'e9', tag: 'nav', depth: 0, auto: true }, ...twice], captureSelection(before, 'e2', []))).toEqual([])
  })

  it('Mehrfachauswahl: Reihenfolge bleibt, Fehlendes fällt weg, keine Doppelten', () => {
    const saved = captureSelection(tree, 'c1', ['c1', 'c2', 't'])
    expect(saved?.targets.map((t) => t.id)).toEqual(['c1', 'c2', 't'])
    expect(resolveSelection(tree.filter((n) => n.id !== 'c2'), saved)).toEqual(['c1', 't'])
    expect(resolveSelection(tree, captureSelection(tree, 'c1', ['c1', 'c1']))).toEqual(['c1'])
  })
})
