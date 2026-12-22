// Comment pins move with their element: anchor `<id>@<rx>,<ry>` (ten-thousandths of the frame) in the signed field anchor,
// position = current position of the element + offset, scaled with the size; if the element is missing, the spot from placement stays.
// Older pins (anchor only ID) and pins on the empty canvas stay absolute. Moving does not change the comment.
// Mutation probes (in the report): offset without scaling (a.rx instead of a.rx/10000*r.w) → "resize" red; addWhiteboardComment
// takes anchor from the caller instead of computing it → "anchor from the position at placement" red.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { addDesignComment, changeDesign, readDesign } from '../src/main/hub/design'
import { listComments } from '../src/main/hub/library'
import { WHITEBOARD_PIN_BOARD, type DesignNote } from '../src/shared/api/hub'
import { createDesignForTool } from '../src/main/mcp/tools'
import { noteRectLookup, parsePinAnchor, pinAnchorFor, pinAnchorId, whiteboardPinPosition } from '../src/shared/whiteboard'

const note = (over: Partial<DesignNote> = {}): DesignNote => ({ id: 'idee', group: null, kind: 'note', text: 'Idee', x: 100, y: 200, width: 240, height: 140, ...over })

describe('pin anchors on elements (pure)', () => {
  it('anchor from spot and frame; reading and ID only', () => {
    const a = pinAnchorFor(note(), 160, 235)
    expect(a).toBe('idee@2500,2500')
    expect(parsePinAnchor(a)).toEqual({ id: 'idee', rx: 2500, ry: 2500 })
    expect(parsePinAnchor('idee')).toEqual({ id: 'idee', rx: null, ry: null })
    expect(parsePinAnchor('nicht gültig')).toBeNull()
    expect(parsePinAnchor('idee@99999,1')).toEqual({ id: 'idee', rx: null, ry: null })
    expect(pinAnchorId(a)).toBe('idee')
    // Connectors have no frame: only the ID
    expect(pinAnchorFor(note({ id: 'linie', kind: 'connector', from: 'a', to: 'b' }), 1, 1)).toBe('linie')
    // A spot far outside is clamped
    expect(pinAnchorFor(note(), 100_000, -100_000)).toBe('idee@20000,-10000')
  })

  it('moves along when moved', () => {
    const pin = { x: 160, y: 235, anchor: 'idee@2500,2500' }
    expect(whiteboardPinPosition(pin, noteRectLookup([note()]))).toEqual({ x: 160, y: 235, state: 'attached' })
    expect(whiteboardPinPosition(pin, noteRectLookup([note({ x: -400, y: 50 })]))).toEqual({ x: -340, y: 85, state: 'attached' })
  })

  it('resize: pin stays at the same relative spot', () => {
    const pin = { x: 160, y: 235, anchor: 'idee@2500,2500' }
    expect(whiteboardPinPosition(pin, noteRectLookup([note({ width: 480, height: 280 })]))).toEqual({ x: 220, y: 270, state: 'attached' })
    // Section without a stored height: default frame as when drawing
    const frame = note({ id: 'f1', kind: 'frame', width: 640, height: undefined, x: 0, y: 0 })
    const a = pinAnchorFor(frame, 320, 210)
    expect(whiteboardPinPosition({ x: 320, y: 210, anchor: a }, noteRectLookup([{ ...frame, width: 1280 }]))).toMatchObject({ x: 640, y: 210 })
  })

  it('element deleted: last known spot, dimmed; older pins and free pins stay absolute', () => {
    expect(whiteboardPinPosition({ x: 160, y: 235, anchor: 'idee@2500,2500' }, noteRectLookup([]))).toEqual({ x: 160, y: 235, state: 'detached' })
    expect(whiteboardPinPosition({ x: 5, y: 6, anchor: 'idee' }, noteRectLookup([note({ x: 999 })]))).toEqual({ x: 5, y: 6, state: 'free' })
    expect(whiteboardPinPosition({ x: 5, y: 6, anchor: 'idee' }, noteRectLookup([]))).toEqual({ x: 5, y: 6, state: 'detached' })
    expect(whiteboardPinPosition({ x: 5, y: 6, anchor: null }, noteRectLookup([note()]))).toEqual({ x: 5, y: 6, state: 'free' })
  })
})

describe('pin anchor in the main process', () => {
  beforeAll(() => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-wbpins-')), deviceName: 'Test' })
    setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => { throw new Error('nicht erwartet') } })
  })

  it('anchor from the position at placement; moving and enlarging the element does not change the comment', async () => {
    const projectId = getRepo().createProject({ name: 'Ideen', path: '/Users/test/ideen' }).id
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Pinnwand', boards: [], mode: 'whiteboard', notes: [{ id: 'idee', kind: 'note', text: 'Erste Idee', x: 100, y: 200, width: 240, height: 140, group: null }] })
    // The caller cannot slip in an offset: it is computed from the element's real position
    const c = await addDesignComment(art.id, 'Genauer?', { board: WHITEBOARD_PIN_BOARD, x: 160, y: 235, anchor: 'idee@9999,9999', target: 'Erste Idee' }, { draft: true })
    expect(c.pin).toEqual({ board: WHITEBOARD_PIN_BOARD, x: 160, y: 235, anchor: 'idee@2500,2500', target: 'Erste Idee' })
    const before = listComments(art.id).find((x) => x.id === c.id)

    const moved = readDesign(art.id).manifest.notes!.map((n) => (n.id === 'idee' ? { ...n, x: 500, y: -100, width: 480, height: 280 } : n))
    changeDesign(art.id, { notes: moved })
    const after = listComments(art.id).find((x) => x.id === c.id)
    expect(after).toEqual(before)
    expect(whiteboardPinPosition(after!.pin!, noteRectLookup(readDesign(art.id).manifest.notes!))).toEqual({ x: 620, y: -30, state: 'attached' })

    // Element removed: pin stays at the spot from placement
    changeDesign(art.id, { notes: [] })
    expect(whiteboardPinPosition(after!.pin!, noteRectLookup(readDesign(art.id).manifest.notes ?? []))).toEqual({ x: 160, y: 235, state: 'detached' })
  })
})
