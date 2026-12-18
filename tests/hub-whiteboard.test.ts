// Whiteboard als Design ohne Boards: Anlegen über die Werkzeug-Logik, Prüfen von Verbindern und Farben, Lesen,
// Ändern als Version, statische Übersicht; Seiten mit Skripten sind beim Abspielen klickbar.
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { changeDesign, getDesignOrNull, hasScripts, readDesign, designSummaryText } from '../src/main/hub/design'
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
})
