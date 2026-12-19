// Whiteboard als Design ohne Boards: Anlegen über die Werkzeug-Logik, Prüfen von Verbindern und Farben, Lesen,
// Ändern als Version, statische Übersicht; Seiten mit Skripten sind beim Abspielen klickbar.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { addDesignComment, changeDesign, getDesignOrNull, hasScripts, readDesign, designSummaryText } from '../src/main/hub/design'
import { artifactCommentText } from '../src/main/hub/library'
import { WHITEBOARD_PIN_BOARD } from '../src/shared/api/hub'
import { createDesignForTool, changeDesignForTool } from '../src/main/mcp/tools'
import { applyWhiteboardOps } from '../src/shared/whiteboard-ops'

let projectId: string
beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-whiteboard-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Ideen', path: '/tmp' }).id
  setDispatcherForTests({ sendToThread: async () => undefined, sendChat: async () => undefined, startThread: async () => { throw new Error('nicht erwartet') } })
})

describe('Whiteboard (Design ohne Boards)', () => {
  it('legt ein Whiteboard an, liest es als Liste und ändert es als neue Version', () => {
    const { notes } = applyWhiteboardOps([], {
      add: [
        { id: 'wege', kind: 'frame', text: 'Wege' },
        { id: 'a', kind: 'note', text: 'Baukasten', frame: 'wege', color: 'green' },
        { id: 'b', kind: 'note', text: 'CMS', frame: 'wege' },
        { kind: 'connector', from: 'a', to: 'b', text: 'oder' }
      ]
    })
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Website bauen', boards: [], mode: 'whiteboard', notes })
    const v = readDesign(art.id)
    expect(v.manifest.mode).toBe('whiteboard')
    expect(v.manifest.boards).toEqual([])
    expect(v.manifest.notes?.find((n) => n.kind === 'connector')).toMatchObject({ from: 'a', to: 'b', text: 'oder' })
    const index = readFileSync(join(getCtx().dataDir, 'artifacts', art.path), 'utf8')
    expect(index).toContain('<svg')
    expect(index).not.toContain('<script')
    expect(designSummaryText(v)).toContain('a · Notiz · grün (green)')

    const next = applyWhiteboardOps(v.manifest.notes!, { add: [{ kind: 'note', text: 'Selbst bauen', frame: 'wege' }] }).notes
    const r = changeDesignForTool({ projectId, threadId: null }, art.id, { notes: next }, 'Notiz ergänzt')
    expect(r.text).toContain('Version 2')
    expect(readDesign(art.id).manifest.notes!.filter((n) => n.kind === 'note')).toHaveLength(3)
  })

  it('weist Verbinder ins Leere, fremde Farben und das Umschalten auf Leinwand ohne Boards ab', () => {
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Leer', boards: [], mode: 'whiteboard', notes: [] })
    const note = { id: 'a', group: null, kind: 'note' as const, text: 'A', x: 0, y: 0, width: 240 }
    expect(() => changeDesign(art.id, { notes: [note, { id: 'v', group: null, kind: 'connector', text: '', x: 0, y: 0, width: 0, from: 'a', to: 'x' }] })).toThrow(/Verbinder/)
    expect(() => changeDesign(art.id, { notes: [{ ...note, color: 'cyan' as never }] })).toThrow(/color/)
    expect(() => changeDesign(art.id, { mode: 'canvas' })).toThrow(/Whiteboard/)
  })

  it('Seiten mit Skripten oder Bedienelementen gelten beim Abspielen als klickbar', () => {
    expect(hasScripts('<button>+</button>')).toBe(true)
    expect(hasScripts('<div onclick="x()">a</div>')).toBe(true)
    expect(hasScripts('<script>let n=0</script>')).toBe(true)
    expect(hasScripts('<h1>Nur Text</h1><p>online ist gut</p>')).toBe(false)
    expect(hasScripts('<p>Phase one = fertig</p>')).toBe(false)
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Zähler', boards: [{ name: 'Seite', html: '<!doctype html><button id="b">0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script>' }, { name: 'Text', html: '<h1>Hallo</h1>' }] })
    const v = getDesignOrNull(art.id)!
    expect(v.manifest.boards.map((b) => !!b.scripted)).toEqual([true, false])
    // nie gespeichert
    expect(readFileSync(join(getCtx().dataDir, 'artifacts', dirname(art.path), 'design.json'), 'utf8')).not.toContain('scripted')
  })

  it('Kommentar-Pins auf dem Whiteboard: Stelle auf der Leinwand, Element nur, wenn es das gibt; nur auf Whiteboards', async () => {
    const { notes } = applyWhiteboardOps([], { add: [{ id: 'idee', kind: 'note', text: 'Erste Idee' }] })
    const art = createDesignForTool({ projectId, threadId: null }, { title: 'Pinnwand', boards: [], mode: 'whiteboard', notes })
    const c = await addDesignComment(art.id, 'Genauer?', { board: WHITEBOARD_PIN_BOARD, x: -120.4, y: 9_999_999, anchor: 'idee', target: 'Erste   Idee' }, { draft: true })
    // Anker = Element-ID und Versatz zum Element (wandert mit, tests/whiteboard-pins.test.ts)
    expect(c.pin).toMatchObject({ board: WHITEBOARD_PIN_BOARD, x: -120, y: 200_000, target: 'Erste Idee' })
    expect(c.pin!.anchor).toMatch(/^idee@-?\d+,20000$/)
    // unbekanntes Element: kein Anker, die Stelle bleibt
    const d = await addDesignComment(art.id, 'Hier frei', { board: WHITEBOARD_PIN_BOARD, x: 10, y: 20, anchor: 'gibtsnicht' }, { draft: true })
    expect(d.pin).toMatchObject({ x: 10, y: 20, anchor: null })
    const text = artifactCommentText({ id: art.id, title: 'Pinnwand', version: 1, kind: 'html', path: art.path }, 'Genauer?', 1, { id: c.id, pin: c.pin!, boardName: 'Whiteboard' })
    expect(text).toContain('Whiteboard „Pinnwand“')
    expect(text).toContain('am Element „Erste Idee“ (id idee in notes)')
    expect(text).toContain('x -120 / y 200000')
    // Auf einem Design mit Boards gibt es keine Whiteboard-Pins
    const board = createDesignForTool({ projectId, threadId: null }, { title: 'Mit Boards', boards: [{ name: 'Start', html: '<h1>Hallo</h1>' }] })
    await expect(addDesignComment(board.id, 'x', { board: WHITEBOARD_PIN_BOARD, x: 1, y: 1 })).rejects.toThrow(/nur auf Whiteboards/)
  })
})
