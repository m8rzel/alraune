// "Create something new": tile row, menu at "Your library", pill menu and slash list have the same
// kinds, colors and icons – all from CREATE_TILES.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createKindSlots } from '../src/renderer/src/lib/create-kinds'

const src = (p: string) => readFileSync(join(__dirname, '..', 'src', 'renderer', 'src', p), 'utf8')

describe('Kinds "Create something new"', () => {
  it('menu: order of the tiles, "Create your own" after the divider', () => {
    // kinds read from the source itself (the file contains JSX and is not loaded here)
    const ids = [...src('components/library/types.tsx').split('const TILE_TABLE')[1].split('\n]')[0].matchAll(/\bid: '([a-z]+)'/g)].map((m) => m[1])
    expect(ids).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard', 'model', 'custom'])
    const slots = createKindSlots(ids.map((id) => ({ id })))
    expect(slots.map((x) => (x.kind === 'separator' ? '|' : x.tile.id))).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard', 'model', '|', 'custom'])
  })

  it('pill menu and slash list: the same kinds, only without "Create your own" (no instruction)', () => {
    const block = src('components/library/types.tsx').split('const TILE_TABLE')[1].split('\n]')[0]
    const entries = block.split(/\n  \{/).slice(1)
    const withInstruction = entries.filter((e) => !/instruction: ''/.test(e)).map((e) => /id: '([a-z]+)'/.exec(e)![1])
    expect(withInstruction).toEqual(['document', 'slides', 'table', 'design', 'data', 'whiteboard', 'model'])
  })

  it('all four places read the same source', () => {
    expect(src('components/library/CreateRow.tsx')).toMatch(/CREATE_TILES\.map/)
    expect(src('components/library/types.tsx')).toMatch(/createKindSlots\(CREATE_TILES\)/)
    const sidebar = src('components/Sidebar.tsx')
    expect(sidebar).toMatch(/createTileEntries\(/)
    expect(sidebar).not.toMatch(/Neues Doc in/)
    expect(src('components/composer/Tags.tsx')).toMatch(/TAG_TILES: CreateTile\[\] = CREATE_TILES\.filter/)
    expect(src('components/Composer.tsx').match(/\.\.\.TAG_TILES\.map/g)).toHaveLength(2) // pill menu and slash list
  })
})
