// „Etwas Neues erstellen“: Kachelreihe, Menü an „Deine Bibliothek“, Pillen-Menü und Schrägstrich-Liste haben dieselben
// Arten, Farben und Symbole – alle aus CREATE_TILES.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createKindSlots } from '../src/renderer/src/lib/create-kinds'

const src = (p: string) => readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', p), 'utf8')

describe('Arten „Etwas Neues erstellen“', () => {
  it('Menü: Reihenfolge der Kacheln, „Eigenes erstellen“ nach der Trennlinie', () => {
    // Arten aus der Quelle selbst gelesen (die Datei enthält JSX und wird hier nicht geladen)
    const ids = [...src('components/library/types.tsx').split('export const CREATE_TILES')[1].split('\n]')[0].matchAll(/\bid: '([a-z]+)'/g)].map((m) => m[1])
    expect(ids).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard', 'custom'])
    const slots = createKindSlots(ids.map((id) => ({ id })))
    expect(slots.map((x) => (x.kind === 'separator' ? '|' : x.tile.id))).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard', '|', 'custom'])
  })

  it('Pillen-Menü und Schrägstrich-Liste: dieselben Arten, nur ohne „Eigenes erstellen“ (keine Anweisung)', () => {
    const block = src('components/library/types.tsx').split('export const CREATE_TILES')[1].split('\n]')[0]
    const entries = block.split(/\n  \{/).slice(1)
    const withInstruction = entries.filter((e) => !/instruction: ''/.test(e)).map((e) => /id: '([a-z]+)'/.exec(e)![1])
    expect(withInstruction).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard'])
  })

  it('alle vier Stellen lesen dieselbe Quelle', () => {
    expect(src('components/library/CreateRow.tsx')).toMatch(/CREATE_TILES\.map/)
    expect(src('components/library/types.tsx')).toMatch(/createKindSlots\(CREATE_TILES\)/)
    const sidebar = src('components/Sidebar.tsx')
    expect(sidebar).toMatch(/createTileEntries\(/)
    expect(sidebar).not.toMatch(/Neues Doc in/)
    expect(src('components/composer/Tags.tsx')).toMatch(/TAG_TILES: CreateTile\[\] = CREATE_TILES\.filter/)
    expect(src('components/Composer.tsx').match(/\.\.\.TAG_TILES\.map/g)).toHaveLength(2) // Pillen-Menü und Schrägstrich-Liste
  })
})
