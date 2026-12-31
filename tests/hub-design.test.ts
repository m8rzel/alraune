// Designs: multi-page artifacts (boards) – create, read, change as versions, lock, restore, log with version.
import { DRAFT_BOARD_ID, PAGE_PIN_BOARD } from '@shared/api/hub'
import { setLocale } from '@shared/i18n'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { addBoardsFromVersion, addDesignComment, changedBoard, listVersionsDescribed, sendDesignDrafts, boardIdFor, changeDesign, changeDesignFromApp, convertToDesign, getDesignOrNull, designChatTarget, designSummaryText, designPrintBoards, exportDesignZip, parseManifest, readBoardHtml, readDesign } from '../src/main/hub/design'
import { buildZip, crc32 } from '../src/main/hub/zip'
import { printPageHtml } from '../src/main/hub/design-print'
import { isBoardPath, withPlayLinks } from '../src/main/hub/design-play'
import { execFileSync } from 'node:child_process'
import { addPageComment, importFile, pdfData, discardDraft, replyComment, addComment, artifactCommentText, getHubArtifact, listComments, resolveComment, listVersions, readArtifactText, restoreVersion, uploadVersion, versionPreview } from '../src/main/hub/library'
import { duplicateArtifact } from '../src/main/hub/library-browse'
import { publishArtifact, changeDesignForTool, createDesignForTool, designCommentsForTool, replyDesignCommentForTool, readArtifactForTool, resolveDesignCommentForTool, readDesignForTool, updateArtifactForTool } from '../src/main/mcp/tools'
import { isEditableBoard, resolveArtifactFile } from '../src/main/artifact-protocol'
import { EDITOR_MARK, withEditor } from '../src/main/hub/design-editor'
import { withPagePins } from '../src/main/hub/page-pins'
import { designLayout, designOverviewLayout, type DesignBoard } from '../src/shared/api/hub'

const sent: string[] = []
let projectId: string
const page = (t: string) => `<!DOCTYPE html><html><body><h1>${t}</h1></body></html>`
const root = () => join(getCtx().dataDir, 'artifacts')

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-design-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'App', path: '/tmp' }).id
  setDispatcherForTests({
    sendToThread: async (_id, text) => void sent.push(text),
    sendChat: async (_id, text) => void sent.push(text),
    startThread: async () => {
      throw new Error('nicht erwartet')
    }
  })
})

function make() {
  return createDesignForTool(
    { projectId, threadId: null },
    {
      title: 'Banking-App',
      boards: [
        { name: 'Startseite', html: page('START') },
        { name: 'Login', group: 'Onboarding', html: page('LOGIN'), width: 390, height: 844 },
        { name: 'Registrierung', group: 'Onboarding', html: page('REG'), width: 390, height: 844 }
      ]
    }
  )
}

describe('Designs', () => {
  it('create: v1 folder with manifest, boards and overview; recognizable as a design', () => {
    const a = make()
    expect(a.path).toMatch(/\/v1\/index\.html$/)
    const dir = join(root(), dirname(a.path))
    for (const f of ['design.json', 'index.html', 'boards/startseite.html', 'boards/login.html', 'boards/registrierung.html']) expect(existsSync(join(dir, f))).toBe(true)
    expect(readFileSync(join(dir, 'index.html'), 'utf8')).toContain('src="boards/login.html"')
    expect(getHubArtifact(a.id).isDesign).toBe(true)
    expect(listVersions(a.id).map((v) => v.version)).toEqual([1])
    const v = readDesign(a.id)
    expect(v.manifest.boards.map((b) => [b.id, b.group, b.width])).toEqual([
      ['startseite', null, 1440],
      ['login', 'Onboarding', 390],
      ['registrierung', 'Onboarding', 390]
    ])
    expect(readDesignForTool(projectId, a.id)).toContain('login · Login · Onboarding · 390×844')
    expect(readDesignForTool(projectId, a.id, 'login')).toContain('LOGIN')
    expect(readArtifactForTool(projectId, a.id)).toContain('Design, version 1')
  })

  it('play: prototype and "fills the window" per board, only true is stored; link script only for boards', () => {
    const a = make()
    changeDesign(a.id, { update: [{ id: 'login', interactive: true, fill: true }] })
    let b = readDesign(a.id).manifest.boards.find((x) => x.id === 'login')!
    expect([b.interactive, b.fill]).toEqual([true, true])
    expect(parseManifest(JSON.stringify(readDesign(a.id).manifest)).boards.find((x) => x.id === 'login')?.interactive).toBe(true)
    changeDesign(a.id, { update: [{ id: 'login', fill: false }] })
    b = readDesign(a.id).manifest.boards.find((x) => x.id === 'login')!
    expect('fill' in b).toBe(false)
    expect(() => changeDesign(a.id, { update: [{ id: 'login', fill: 'ja' as unknown as boolean }] })).toThrow(/true oder false/)
    const html = withPlayLinks('<html><body><a href="boards/kasse.html">x</a></body></html>')
    expect(html).toMatch(/play-go[\s\S]*<\/script><\/body>/)
    expect(isBoardPath('/boards/kasse.html')).toBe(true)
    expect(isBoardPath('/@v3/boards/kasse.html')).toBe(true)
    expect(isBoardPath('/index.html')).toBe(false)
    expect(isBoardPath('/boards/../x.html')).toBe(false)
  })

  it('board switches: locked and preview image (only one); old HTML draft becomes a design as a new version', () => {
    const a = make()
    changeDesign(a.id, { update: [{ id: 'login', locked: true, cover: true }] })
    changeDesign(a.id, { update: [{ id: 'startseite', cover: true }] })
    const bs = readDesign(a.id).manifest.boards
    expect(bs.filter((b) => b.cover).map((b) => b.id)).toEqual(['startseite'])
    expect(bs.find((b) => b.id === 'login')?.locked).toBe(true)
    // Harnesses may not change or delete locked boards, but may copy them
    expect(() => changeDesignForTool({ projectId, threadId: null }, a.id, { setHtml: [{ id: 'login', html: page('X') }] })).toThrow(/locked/)
    expect(() => changeDesignForTool({ projectId, threadId: null }, a.id, { update: [{ id: 'login', locked: false }] })).toThrow(/locked/)
    expect(() => changeDesignForTool({ projectId, threadId: null }, a.id, { remove: ['login'] })).toThrow(/locked/)
    changeDesignForTool({ projectId, threadId: null }, a.id, { duplicate: [{ id: 'login' }] })
    expect(readDesign(a.id).manifest.boards.filter((b) => b.locked).map((b) => b.id)).toEqual(['login'])
    const draft = publishArtifact({ projectId, threadId: null }, { title: 'Alter Entwurf', html: '<!DOCTYPE html><html><body><h1>ENTWURF</h1><img src="logo.png"></body></html>' })
    const dir = dirname(join(getCtx().dataDir, 'artifacts', getHubArtifact(draft.id).path))
    writeFileSync(join(dir, 'logo.png'), 'PNG')
    const v = convertToDesign(draft.id)
    expect(v.version).toBe(2)
    expect(v.manifest.boards.map((b) => `${b.id}:${b.fill}`)).toEqual(['seite:true'])
    expect(readBoardHtml(draft.id, 'seite')).toContain('ENTWURF')
    expect(existsSync(join(dirname(join(getCtx().dataDir, 'artifacts', getHubArtifact(draft.id).path)), 'boards', 'logo.png'))).toBe(true)
    expect(getHubArtifact(draft.id).isDesign).toBe(true)
    expect(readArtifactText(draft.id, 1).text).toContain('ENTWURF')
    expect(convertToDesign(draft.id).version).toBe(2) // already a design: nothing new
  })

  it('old draft in the editing canvas: one page, the first change from the app converts, the harness does not', async () => {
    const draft = publishArtifact({ projectId, threadId: null }, { title: 'Entwurf ohne Knopf', html: '<!DOCTYPE html><html><body><h1>ALT</h1></body></html>' })
    expect(getDesignOrNull(draft.id)).toBeNull()
    const view = getDesignOrNull(draft.id, undefined, true)!
    expect(view.draft).toBe(true)
    expect(view.manifest.boards.map((b) => b.id)).toEqual([DRAFT_BOARD_ID])
    expect(readBoardHtml(draft.id, DRAFT_BOARD_ID)).toContain('ALT')
    expect(designPrintBoards(draft.id).boards.map((b) => b.id)).toEqual([DRAFT_BOARD_ID]) // PNG export of the page
    // Comment on the draft's page stays a page pin
    const c = await addDesignComment(draft.id, 'Farbe?', { board: DRAFT_BOARD_ID, x: 10, y: 20 }, { draft: true })
    expect(c.pin?.board).toBe(PAGE_PIN_BOARD)
    // Harness: no silent conversion
    expect(() => changeDesign(draft.id, { notes: [] })).toThrow(/kein Design/)
    const after = changeDesignFromApp(draft.id, { setHtml: [{ id: DRAFT_BOARD_ID, html: '<!DOCTYPE html><html><body><h1>NEU</h1></body></html>' }], baseVersion: 1 }, 'Text geändert', 'Du')
    expect(after.draft).toBeUndefined()
    expect(after.version).toBe(3) // 2 = converted, 3 = the change
    expect(readBoardHtml(draft.id, DRAFT_BOARD_ID)).toContain('NEU')
    expect(readArtifactText(draft.id, 1).text).toContain('ALT') // the original stays in the history
    expect(getDesignOrNull(draft.id, 1, true)?.draft).toBe(true)
  })

  it('canvas: shapes and pen drawings are stored validated and go into the short description', () => {
    const a = make()
    changeDesign(a.id, {
      notes: [
        { id: 'r1', group: null, kind: 'shape', shape: 'ellipse', text: '', x: 10.4, y: 20, width: 100, height: 50 },
        { id: 'p1', group: null, kind: 'shape', shape: 'arrow', text: '', x: 0, y: 0, width: 80, height: 40, points: [80, 0, 0, 40] },
        { id: 'd1', group: null, kind: 'drawing', text: '', x: 5, y: 5, width: 30, height: 30, points: [0, 0, 10.6, 10, 30, 30] }
      ]
    })
    const n = readDesign(a.id).manifest.notes!
    expect(n.map((x) => `${x.id}:${x.kind}:${x.shape ?? ''}:${x.height}`)).toEqual(['r1:shape:ellipse:50', 'p1:shape:arrow:40', 'd1:drawing::30'])
    expect(n[0].x).toBe(10)
    expect(n[2].points).toEqual([0, 0, 11, 10, 30, 30])
    expect(() => changeDesign(a.id, { notes: [{ id: 'd2', group: null, kind: 'drawing', text: '', x: 0, y: 0, points: [1, 2, 3] }] })).toThrow(/Zeichnung ungültig/)
    expect(() => changeDesign(a.id, { notes: [{ id: 'p2', group: null, kind: 'shape', shape: 'arrow', text: '', x: 0, y: 0, points: [0, 0, 1, 1, 2, 2] }] })).toThrow(/Pfeil ungültig/)
    const text = designSummaryText(readDesign(a.id))
    expect(text).toContain('- Shape (ellipse)')
    expect(text).toContain('"points":[0,0,11,10,30,30]')
  })

  it('canvas: shape colors only as #rrggbb, new artboard at the dragged-out spot', () => {
    const a = make()
    changeDesign(a.id, { notes: [{ id: 'r1', group: null, kind: 'shape', shape: 'rect', text: '', x: 0, y: 0, width: 50, height: 50, fill: '#FFAA00', stroke: '#112233' }] })
    expect(readDesign(a.id).manifest.notes![0]).toMatchObject({ fill: '#ffaa00', stroke: '#112233' })
    expect(() => changeDesign(a.id, { notes: [{ id: 'r2', group: null, kind: 'shape', text: '', x: 0, y: 0, fill: 'red" onload="x' }] })).toThrow(/#rrggbb/)
    expect(() => changeDesign(a.id, { notes: [{ id: 'n1', group: null, kind: 'note', text: 'x', x: 0, y: 0, fill: '#ffffff' }] })).toThrow(/nur bei Formen/)
    const r = changeDesign(a.id, { add: [{ name: 'Zeichenfläche', html: page('Z'), width: 400, height: 300, x: 2000.4, y: -50 }] })
    const b = readDesign(a.id).manifest.boards.find((x) => x.id === r.added[0])!
    expect([b.x, b.y, b.width, b.height]).toEqual([2000, -50, 400, 300])
    expect(() => changeDesign(a.id, { add: [{ name: 'Halb', html: page('H'), x: 5 }] })).toThrow(/x und y nur zusammen/)
  })

  it('canvas: groups (cluster) on boards and elements, a copy does not belong to them', () => {
    const a = make()
    changeDesign(a.id, { update: [{ id: 'login', cluster: 'g1' }], notes: [{ id: 'r1', group: null, kind: 'shape', text: '', x: 0, y: 0, cluster: 'g1' }] })
    let m = readDesign(a.id).manifest
    expect(m.boards.find((b) => b.id === 'login')!.cluster).toBe('g1')
    expect(m.notes![0].cluster).toBe('g1')
    const r = changeDesign(a.id, { duplicate: [{ id: 'login' }] })
    expect(readDesign(a.id).manifest.boards.find((b) => b.id === r.added[0])!.cluster).toBeUndefined()
    expect(() => changeDesign(a.id, { update: [{ id: 'login', cluster: 'Nicht OK!' }] })).toThrow(/cluster/)
    expect(() => changeDesign(a.id, { notes: [{ id: 'r9', group: null, kind: 'shape', text: '', x: 0, y: 0, cluster: '<g>' }] })).toThrow(/cluster/)
    changeDesign(a.id, { update: [{ id: 'login', cluster: null }] })
    m = readDesign(a.id).manifest
    expect(m.boards.find((b) => b.id === 'login')!.cluster).toBeUndefined()
  })

  it('change: replace, add, rename, move board – one version each, IDs stay', () => {
    const a = make()
    changeDesignForTool({ projectId, threadId: null }, a.id, { setHtml: [{ id: 'login', html: page('LOGIN-NEU') }] }, 'Login neu')
    expect(readBoardHtml(a.id, 'login')).toContain('LOGIN-NEU')
    expect(readBoardHtml(a.id, 'login', 1)).toContain('>LOGIN<')
    expect(readBoardHtml(a.id, 'startseite')).toContain('START')
    const r = changeDesign(a.id, { add: [{ name: 'Login', group: 'Onboarding', html: page('L2'), after: 'login' }] })
    expect(r.added).toEqual(['login-2'])
    changeDesign(a.id, { update: [{ id: 'login', name: 'Anmelden' }], order: ['registrierung'] }, 'umbenannt')
    const v = readDesign(a.id)
    expect(v.version).toBe(4)
    expect(v.manifest.boards.map((b) => `${b.id}:${b.name}`)).toEqual(['registrierung:Registrierung', 'startseite:Startseite', 'login:Anmelden', 'login-2:Login'])
    expect(listVersions(a.id)[0].note).toBe('umbenannt')
  })

  it('limits: unknown board, last board, duplicate order, wrong size', () => {
    const a = make()
    expect(() => changeDesign(a.id, { setHtml: [{ id: 'gibtsnicht', html: page('x') }] })).toThrow(/gibt es nicht/)
    expect(() => changeDesign(a.id, { remove: ['startseite', 'login', 'registrierung'] })).toThrow(/mindestens ein Board/)
    expect(() => changeDesign(a.id, { order: ['login', 'login'] })).toThrow(/doppelt/)
    expect(() => changeDesign(a.id, { update: [{ id: 'login', width: 10 }] })).toThrow(/120 und 8000/)
    expect(readDesign(a.id).version).toBe(1)
    expect(() => parseManifest('{"format":"x"}')).toThrow()
    expect(boardIdFor('Über uns & Kontakt', new Set())).toBe('uber-uns-kontakt')
  })

  it('lock: artifact_update and file upload do not destroy a design', () => {
    const a = make()
    expect(() => updateArtifactForTool({ projectId, threadId: null }, a.id, { html: page('x') })).toThrow(/design_set_board/)
    expect(() => uploadVersion(a.id, join(root(), a.path))).toThrow(/Design/)
    expect(() => readArtifactText(a.id)).toThrow(/design_read/)
    expect(getHubArtifact(a.id).isDesign).toBe(true)
    expect(artifactCommentText(getRepo().getArtifact(a.id)!, 'Logo größer')).toContain('design_set_board')
  })

  it('restoring and duplicating take the whole folder along', () => {
    const a = make()
    changeDesign(a.id, { remove: ['registrierung'] })
    restoreVersion(a.id, 1)
    const v = readDesign(a.id)
    expect(v.version).toBe(3)
    expect(v.manifest.boards.map((b) => b.id)).toContain('registrierung')
    expect(readBoardHtml(a.id, 'registrierung')).toContain('REG')
    const copy = duplicateArtifact(a.id)
    expect(copy.isDesign).toBe(true)
    expect(readBoardHtml(copy.id, 'registrierung')).toContain('REG')
  })

  it('viewing versions creates nothing; restore only on a real difference, exactly once', () => {
    const a = make()
    changeDesign(a.id, { setHtml: [{ id: 'login', html: page('LOGIN 2') }] }, 'Login überarbeitet', 'Claude Code')
    changeDesign(a.id, { remove: ['registrierung'] }, undefined, 'Du')
    expect(getHubArtifact(a.id).version).toBe(3)
    // View different versions ten times: zero new versions
    for (let i = 0; i < 10; i++) {
      versionPreview(a.id, (i % 3) + 1)
      readDesign(a.id, (i % 3) + 1)
    }
    expect(listVersions(a.id)).toHaveLength(3)
    // Restoring creates exactly one, the same source again nothing
    restoreVersion(a.id, 1)
    expect(getHubArtifact(a.id).version).toBe(4)
    restoreVersion(a.id, 1)
    expect(getHubArtifact(a.id).version).toBe(4)
    // Same content as the current state (v1 = v4): nothing either
    restoreVersion(a.id, 4)
    expect(listVersions(a.id)).toHaveLength(4)
    // Readable entries: who and what
    const list = listVersionsDescribed(a.id)
    const byV = new Map(list.map((v) => [v.version, v]))
    expect(byV.get(1)!.summary).toBe('Erste Fassung, 3 Boards')
    expect(byV.get(2)!.summary).toBe('Board geändert: Login')
    expect(byV.get(2)!.author).toBe('Claude Code')
    expect(byV.get(3)!.summary).toBe('Entfernt: Registrierung')
    expect(byV.get(3)!.author).toBe('Du')
    expect(byV.get(4)!.restoredFrom).toBe(1)
    expect(byV.get(4)!.summary).toBe('Wiederhergestellt aus Version 1')
  })

  it('placing an older version as new boards alongside replaces nothing', () => {
    const a = make()
    changeDesign(a.id, { setHtml: [{ id: 'startseite', html: page('START NEU') }] })
    const v = addBoardsFromVersion(a.id, 1)
    expect(v.version).toBe(3)
    const names = v.manifest.boards.map((b) => b.name)
    expect(names).toContain('Startseite')
    expect(names).toContain('Startseite (Version 1)')
    // Unchanged boards do not come twice
    expect(names).not.toContain('Login (Version 1)')
    expect(() => addBoardsFromVersion(a.id, 3)).toThrow(/keine Boards/)
    expect(readBoardHtml(a.id, 'startseite')).toContain('START NEU')
    const old = v.manifest.boards.find((b) => b.name === 'Startseite (Version 1)')!
    expect(readBoardHtml(a.id, old.id)).toContain('START')
    expect(readBoardHtml(a.id, old.id)).not.toContain('START NEU')
  })

  it('tool changes carry the harness or the coordinator as author', () => {
    const a = make()
    changeDesignForTool({ projectId, threadId: null }, a.id, { setHtml: [{ id: 'login', html: page('L3') }] }, 'Login')
    expect(listVersions(a.id).find((v) => v.version === 2)!.author).toBe('Koordinator')
  })

  it('older version: preview via @v<n> in the scheme, log resolves the version', () => {
    const a = make()
    changeDesign(a.id, { setHtml: [{ id: 'login', html: page('NEU') }] })
    expect(versionPreview(a.id, 1)).toEqual({ kind: 'html', designUrl: `leitstand-artifact://${a.id}/@v1/` })
    const lookup = (id: string, version?: number) => {
      const art = getRepo().getArtifact(id)
      if (!art) return null
      if (version === undefined) return art
      return { path: listVersions(id).find((v) => v.version === version)!.path }
    }
    const old = resolveArtifactFile(`leitstand-artifact://${a.id}/@v1/boards/login.html`, root(), lookup)!
    expect(readFileSync(old, 'utf8')).toContain('>LOGIN<')
    const cur = resolveArtifactFile(`leitstand-artifact://${a.id}/boards/login.html`, root(), lookup)!
    expect(readFileSync(cur, 'utf8')).toContain('NEU')
    expect(resolveArtifactFile(`leitstand-artifact://${a.id}/@v1%2F..%2F..%2F..%2Fx`, root(), lookup)).toBeNull()
    expect(resolveArtifactFile(`leitstand-artifact://${a.id}/@v1/..%2F..%2Fv2%2Fboards%2Flogin.html`, root(), lookup)).toBeNull()
  })

  it('comment on a design goes to the project chat with the design tools', async () => {
    const a = make()
    sent.length = 0
    await addComment(a.id, 'Seite Kontakt ergänzen')
    expect(sent[0]).toMatch(/design_read.*design_add_board/)
  })

  it('comment pins: spot and element go to the harness, it resolves with a note; counter only open ones', async () => {
    const a = make()
    sent.length = 0
    const c = await addDesignComment(a.id, 'Überschrift größer', { board: 'login', x: 9999, y: 40.4, anchor: 'e2', target: 'h1 „LOGIN“' })
    expect(c.pin).toEqual({ board: 'login', x: 390, y: 40, anchor: 'e2', target: 'h1 „LOGIN“' })
    expect(sent[0]).toContain(`Kommentar ${c.id}`)
    expect(sent[0]).toMatch(/Board „Login“ \(board_id login\), am Element h1 „LOGIN“ \(data-ls-id="e2"/)
    expect(sent[0]).toContain(`design_resolve_comment mit artifact_id ${a.id}, comment_id ${c.id}`)
    await expect(addDesignComment(a.id, 'x', { board: 'gibtsnicht', x: 1, y: 1 })).rejects.toThrow(/Board/)
    // sloppy anchor is discarded
    expect((await addDesignComment(a.id, 'Abstand', { board: 'login', x: 1, y: 1, anchor: '"><x' })).pin?.anchor).toBeNull()
    expect(getHubArtifact(a.id).commentCount).toBe(2)
    expect(readDesignForTool(projectId, a.id)).toContain(`Open comments (2)`)
    expect(designCommentsForTool(projectId, a.id, false)).toContain(c.id)
    expect(() => resolveDesignCommentForTool(projectId, a.id, 'acm_fremd', 'x')).toThrow(/does not belong/)
    expect(resolveDesignCommentForTool(projectId, a.id, c.id, 'Auf 48 px vergrößert')).toContain('resolved')
    const done = listComments(a.id).find((x) => x.id === c.id)!
    expect(done.resolvedAt).not.toBeNull()
    expect(done.resolution).toBe('Auf 48 px vergrößert')
    expect(getHubArtifact(a.id).commentCount).toBe(1)
    expect(designCommentsForTool(projectId, a.id, false)).not.toContain(c.id)
    expect(designCommentsForTool(projectId, a.id, true)).toContain('resolved: Auf 48 px vergrößert')
    // reopening deletes the note
    expect(resolveComment(c.id, false).resolution).toBeNull()
    expect(getHubArtifact(a.id).commentCount).toBe(2)
  })

  it('canvas: position, notes and slides survive content changes; without position automatically in a row', () => {
    const a = make()
    const auto = designLayout(readDesign(a.id).manifest.boards)
    expect(auto.get('login')).toEqual({ x: 0, y: 0 })
    expect(auto.get('registrierung')).toEqual({ x: 390 + 120, y: 0 })
    changeDesign(a.id, {
      update: [{ id: 'login', x: 800, y: 40 }],
      notes: [{ id: 'n1', group: 'Onboarding', kind: 'note', text: 'Passkey zuerst', x: 0, y: -300 }],
      mode: 'slides'
    })
    changeDesign(a.id, { setHtml: [{ id: 'registrierung', html: page('REG2') }] })
    const m = readDesign(a.id).manifest
    expect(m.mode).toBe('slides')
    expect(m.boards.find((b) => b.id === 'login')).toMatchObject({ x: 800, y: 40 })
    expect(m.notes).toEqual([{ id: 'n1', group: 'Onboarding', kind: 'note', text: 'Passkey zuerst', x: 0, y: -300, width: 240 }])
    // Free boards move to the right of the fixed ones
    expect(designLayout(m.boards).get('registrierung')).toEqual({ x: 800 + 390 + 120, y: 0 })
    expect(readDesignForTool(projectId, a.id)).toMatch(/slides[\s\S]*Passkey zuerst/)
    expect(() => changeDesign(a.id, { update: [{ id: 'login', x: 5 }] })).toThrow(/zusammen/)
    expect(() => changeDesign(a.id, { notes: [{ id: 'BAD ID', group: null, kind: 'note', text: '', x: 0, y: 0 }] })).toThrow(/Notiz ungültig/)
    changeDesign(a.id, { mode: 'canvas', notes: [] })
    expect(readDesign(a.id).manifest.mode).toBeUndefined()
    expect(readDesign(a.id).manifest.notes).toBeUndefined()
  })

  it('canvas/slides display is a view setting: no new version; thumbnail shows the changed board', () => {
    const a = make()
    const before = listVersions(a.id).length
    const v = readDesign(a.id).version
    expect(changeDesignFromApp(a.id, { mode: 'slides', baseVersion: v }, 'Als Folien', 'Marcel').manifest.mode).toBe('slides')
    expect(changeDesignFromApp(a.id, { mode: 'slides' }, 'Als Folien', 'Marcel').version).toBe(v) // same: nothing
    expect(readDesign(a.id).version).toBe(v)
    expect(listVersions(a.id)).toHaveLength(before)
    changeDesignFromApp(a.id, { mode: 'canvas' }, 'Als Leinwand', 'Marcel')
    expect(readDesign(a.id).manifest.mode).toBeUndefined()
    expect(listVersions(a.id)).toHaveLength(before)
    // together with other changes it stays one version
    expect(changeDesign(a.id, { mode: 'slides', notes: [] }).view.version).toBe(v + 1)
    expect(() => changeDesign(a.id, { mode: 'quer' as never })).toThrow(/canvas, slides oder whiteboard/)
    // changed board per version
    const n = changeDesign(a.id, { setHtml: [{ id: 'registrierung', html: page('NEU') }] }).view.version
    expect(changedBoard(a.id, n)).toBe('registrierung')
    expect(changedBoard(a.id, 1)).toBeNull()
    // Restoring keeps the current display (v1 was canvas, now slides)
    expect(readDesign(a.id).manifest.mode).toBe('slides')
    restoreVersion(a.id, 1)
    expect(readDesign(a.id).manifest.mode).toBe('slides')
  })

  it('editor: stale base is merged, one editing pass stays one version', () => {
    const a = make()
    const v2 = changeDesign(a.id, { setHtml: [{ id: 'login', html: page('A') }], baseVersion: 1, amend: true }, 'Board „Login“ bearbeitet').view.version
    expect(v2).toBe(2) // v1 is never overwritten
    const v = changeDesign(a.id, { setHtml: [{ id: 'login', html: page('B') }], baseVersion: 2, amend: true }, 'Board „Login“ bearbeitet').view.version
    expect(v).toBe(2)
    expect(readBoardHtml(a.id, 'login')).toContain('>B<')
    expect(listVersions(a.id).map((x) => x.version)).toEqual([2, 1])
    // Foreign writer in between (other board): own change still lands, the foreign one stays – new version
    changeDesign(a.id, { setHtml: [{ id: 'startseite', html: page('H') }] }, 'von der Harness')
    const r = changeDesign(a.id, { setHtml: [{ id: 'login', html: page('C') }], baseVersion: 2, amend: true }, 'Board „Login“ bearbeitet').view
    expect(r.version).toBe(4)
    expect(r.merge).toMatchObject({ from: 2, conflicts: [], rebased: [] })
    expect(readBoardHtml(a.id, 'login')).toContain('>C<')
    expect(readBoardHtml(a.id, 'startseite')).toContain('>H<')
    // Notes: canvas on an old state does not overwrite foreign notes (it never saw them → they stay)
    changeDesign(a.id, { notes: [{ id: 'h1', group: null, kind: 'note', text: 'von der Harness', x: 0, y: 0 }] }, 'Notiz der Harness')
    const mine = changeDesign(a.id, { notes: [{ id: 'm1', group: null, kind: 'note', text: 'meine', x: 5, y: 5 }], baseVersion: 4, amend: true }, 'Notizen geändert').view
    expect(mine.manifest.notes?.map((n) => n.text).sort()).toEqual(['meine', 'von der Harness'])
    // Same element: own version applies, conflict with a readable name
    changeDesign(a.id, { notes: [{ id: 'h1', group: null, kind: 'note', text: 'von der Harness', x: 0, y: 900 }, { id: 'm1', group: null, kind: 'note', text: 'meine', x: 5, y: 5 }] }, 'Harness schiebt')
    const c = changeDesign(a.id, { notes: [{ id: 'h1', group: null, kind: 'note', text: 'von der Harness', x: 700, y: 0 }, { id: 'm1', group: null, kind: 'note', text: 'meine', x: 5, y: 5 }], baseVersion: mine.version, amend: true }, 'Notizen geändert').view
    expect(c.manifest.notes?.find((n) => n.id === 'h1')).toMatchObject({ x: 700, y: 0 })
    expect(c.merge?.conflicts).toEqual([{ kind: 'note', id: 'h1', label: 'Notiz „von der Harness“', kept: 'mine' }])
    // Position on a newer state (no HTML change)
    expect(changeDesign(a.id, { update: [{ id: 'login', x: 1, y: 2 }], baseVersion: 2, amend: true }, 'Anordnung geändert').view.manifest.boards.find((b) => b.id === 'login')).toMatchObject({ x: 1, y: 2 })
  })

  it('delete vs. move: board stays with content; without a readable old state it is rejected', () => {
    const a = make()
    changeDesign(a.id, { setHtml: [{ id: 'login', html: page('Inhalt') }] }, 'Ausgang')
    const base = readDesign(a.id).version
    changeDesign(a.id, { remove: ['login'] }, 'Harness löscht')
    const r = changeDesign(a.id, { update: [{ id: 'login', x: 40, y: 50 }], baseVersion: base, amend: true }, 'Anordnung geändert').view
    expect(r.manifest.boards.find((b) => b.id === 'login')).toMatchObject({ x: 40, y: 50 })
    expect(readBoardHtml(a.id, 'login')).toContain('>Inhalt<')
    expect(() => changeDesign(a.id, { update: [{ id: 'login', x: 1, y: 1 }], baseVersion: 999, amend: true }, 'Anordnung geändert')).toThrow(/inzwischen geändert/)
  })

  it('board HTML changed on both sides: merged character-exactly, editor gets "rebased"; baseHtml afterwards', () => {
    const a = make()
    const two = (x: string, y: string) => `<!DOCTYPE html><html><body><h1>${x}</h1><p>${y}</p></body></html>`
    changeDesign(a.id, { setHtml: [{ id: 'login', html: two('Titel', 'Text') }] }, 'Ausgang')
    const base = readDesign(a.id).version
    changeDesign(a.id, { setHtml: [{ id: 'login', html: two('Titel', 'Text von Bea') }] }, 'Bea')
    const sent = two('Titel von Ali', 'Text')
    const r = changeDesign(a.id, { setHtml: [{ id: 'login', html: sent }], baseVersion: base, amend: true }, 'Board „Login“ bearbeitet').view
    expect(readBoardHtml(a.id, 'login')).toBe(two('Titel von Ali', 'Text von Bea'))
    expect(r.merge).toMatchObject({ mergedHtml: ['login'], rebased: ['login'] })
    // Kept typing before reloading: baseHtml = sent text → nothing duplicated, nothing reverted
    const r2 = changeDesign(a.id, { setHtml: [{ id: 'login', html: two('Titel von Ali!', 'Text'), baseHtml: sent }], baseVersion: base, amend: true }, 'Board „Login“ bearbeitet').view
    expect(readBoardHtml(a.id, 'login')).toBe(two('Titel von Ali!', 'Text von Bea'))
    expect(r2.merge?.rebased).toEqual(['login'])
  })

  it('editing a page in English: the converted draft keeps the board ID the editor has open', () => {
    setLocale('en')
    try {
      const draft = publishArtifact({ projectId, threadId: null }, { title: 'Landing', html: '<!DOCTYPE html><html><body><p>one</p></body></html>' })
      const v = changeDesignFromApp(draft.id, { setHtml: [{ id: DRAFT_BOARD_ID, html: '<!DOCTYPE html><html><body><p>two</p></body></html>' }], baseVersion: 1, amend: true }, 'Board “Page” edited', 'You')
      expect(v.manifest.boards).toMatchObject([{ id: DRAFT_BOARD_ID, name: 'Page', fill: true }])
      expect(readBoardHtml(draft.id, DRAFT_BOARD_ID)).toContain('two')
    } finally {
      setLocale('de')
    }
  })

  it('editor script: only for current boards, source embedded and safely escaped', () => {
    expect(isEditableBoard('/boards/login.html', '/x/v2/boards/login.html')).toBe(true)
    expect(isEditableBoard('/index.html', '/x/v2/index.html')).toBe(false)
    expect(isEditableBoard('/@v1/boards/login.html', '/x/v1/boards/login.html')).toBe(false)
    const src = '<!DOCTYPE html><html><body><p>a</p><script>var s="</script>"</script></body></html>'
    const out = withEditor(src)
    expect(out.startsWith('<!DOCTYPE html><html><body><p>a</p>')).toBe(true)
    expect(out.indexOf(EDITOR_MARK)).toBeLessThan(out.lastIndexOf('</body>'))
    const json = /<script type="application\/json"[^>]*>([^<]*)<\/script>/.exec(out)![1]
    expect(JSON.parse(json)).toBe(src)
    expect(withEditor('<p>ohne body</p>')).toMatch(/^<p>ohne body<\/p><script/)
  })

  it('export: ZIP with all boards (also older version), valid for unzip; print order; chat target', () => {
    expect(crc32(Buffer.from('123456789'))).toBe(0xcbf43926)
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-zip-'))
    const raw = join(dir, 'roh.zip')
    writeFileSync(raw, buildZip([{ name: 'a/ä.txt', data: Buffer.from('hallo '.repeat(200)) }, { name: 'a/leer.txt', data: Buffer.alloc(0) }]))
    expect(execFileSync('unzip', ['-t', raw]).toString()).toMatch(/No errors detected/)
    expect(() => buildZip([{ name: '../x', data: Buffer.alloc(1) }])).toThrow(/Ungültiger Pfad/)

    const a = make()
    changeDesign(a.id, { setHtml: [{ id: 'login', html: page('NEU') }] }, 'v2')
    const zip = join(dir, 'design.zip')
    exportDesignZip(a.id, zip)
    expect(execFileSync('unzip', ['-t', zip]).toString()).toMatch(/No errors detected/)
    const names = execFileSync('unzip', ['-Z1', zip]).toString().trim().split('\n').sort()
    expect(names).toEqual(['Banking-App/boards/login.html', 'Banking-App/boards/registrierung.html', 'Banking-App/boards/startseite.html', 'Banking-App/design.json', 'Banking-App/index.html'])
    expect(execFileSync('unzip', ['-p', zip, 'Banking-App/boards/login.html']).toString()).toContain('NEU')
    const old = join(dir, 'alt.zip')
    exportDesignZip(a.id, old, 1)
    expect(execFileSync('unzip', ['-p', old, 'Banking-App/boards/login.html']).toString()).toContain('LOGIN')

    const p = designPrintBoards(a.id)
    expect(p.version).toBe(2)
    expect(p.boards.map((b) => b.id)).toEqual(['startseite', 'login', 'registrierung'])
    expect(designChatTarget(a.id)).toEqual({ projectId, threadId: null, title: 'Banking-App' })
    // Print page: one page per board in board size, boards relative (same origin)
    const html = printPageHtml(readDesign(a.id).manifest)
    expect(html.match(/@page p\d/g)).toHaveLength(3)
    expect(html).toContain('size: 390px 844px')
    expect(html).toContain('src="boards/login.html"')
  })

  it('collect comments and send them bundled; thread on the pin with replies from user and harness', async () => {
    const a = make()
    const n0 = sent.length
    const d1 = await addDesignComment(a.id, 'Logo größer', { board: 'login', x: 10, y: 20 }, { draft: true })
    const d2 = await addDesignComment(a.id, 'Abstand oben', { board: 'startseite', x: 5, y: 5 }, { draft: true })
    const d3 = await addDesignComment(a.id, 'doch nicht', { board: 'login', x: 1, y: 1 }, { draft: true })
    expect(sent.length).toBe(n0) // collected, nothing sent
    expect(d1.draft && d2.draft).toBe(true)
    expect(designCommentsForTool(projectId, a.id, false)).not.toContain('Logo größer') // harness does not see unsent ones
    discardDraft(d3.id)
    expect(listComments(a.id).some((c) => c.id === d3.id)).toBe(false)
    expect(await sendDesignDrafts(a.id)).toEqual({ sent: 2, error: null })
    expect(sent.length).toBe(n0 + 1) // one message
    expect(sent.at(-1)).toMatch(/2 gesammelte Kommentare/)
    expect(sent.at(-1)).toContain('Board „Login“')
    expect(sent.at(-1)).toContain(d2.id)
    expect(listComments(a.id).filter((c) => c.draft)).toHaveLength(0)
    expect((await sendDesignDrafts(a.id)).sent).toBe(0)
    expect(() => discardDraft(d1.id)).toThrow(/Nur gesammelte/)

    // Thread: harness asks, user replies (goes to the harness), reply reopens resolved
    expect(await replyDesignCommentForTool(projectId, a.id, d1.id, 'Wie groß genau?')).toMatch(/saved/)
    expect(sent.length).toBe(n0 + 1)
    const r = await replyComment(d1.id, 'Doppelt so groß')
    expect(r.parentId).toBe(d1.id)
    expect(sent.at(-1)).toMatch(/Antwort zu Kommentar/)
    expect(sent.at(-1)).toContain('Doppelt so groß')
    await expect(replyComment(r.id, 'x')).rejects.toThrow(/auf den Kommentar selbst/)
    const txt = designCommentsForTool(projectId, a.id, false)
    expect(txt).toContain('↳ Harness: Wie groß genau?')
    expect(txt).toContain('↳ User: Doppelt so groß')
    expect(getHubArtifact(a.id).commentCount).toBe(2) // replies do not count
    resolveComment(d1.id, true, 'erledigt')
    await replyComment(d1.id, 'Noch etwas größer bitte')
    expect(listComments(a.id).find((c) => c.id === d1.id)!.resolvedAt).toBeNull()
  })

  it('pins on Markdown and PDF: spot in the text or page in PDF points', async () => {
    const md = publishArtifact({ projectId, threadId: null }, { title: 'Notiz', markdown: '# Titel\n\nErster Absatz.' })
    const m = await addPageComment(md.id, 'Kürzer', { board: '_page', x: 40, y: 80, anchor: 'page:2', target: 'Absatz „Erster Absatz.“' })
    expect(m.pin).toEqual({ board: '_page', x: 40, y: 80, anchor: null, target: 'Absatz „Erster Absatz.“' })
    expect(sent.at(-1)).toContain('Stelle im Text bei Absatz „Erster Absatz.“')
    expect(sent.at(-1)).not.toMatch(/\d px|\dpx/) // no pixel value (IDs contain "px" by chance)
    expect((await addPageComment(md.id, 'Block', { board: '_page', x: 500, y: 4, anchor: 'block:3', target: 'Listenpunkt „A“' })).pin?.anchor).toBe('block:3')
    expect(designCommentsForTool(projectId, md.id, false)).toContain('· Text · Listenpunkt „A“')
    await expect(addPageComment(make().id, 'x', { board: '_page', x: 1, y: 1, anchor: 'page:0' })).rejects.toThrow()
    // PDF: page in the anchor, rejected without a valid page
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-pdf-'))
    const file = join(dir, 'Bericht.pdf')
    writeFileSync(file, '%PDF-1.4\n%%EOF\n')
    const pdf = importFile({ projectId, filePath: file })
    expect(pdf.kind).toBe('file')
    await expect(addPageComment(pdf.id, 'x', { board: '_page', x: 1, y: 1, anchor: 'page:x' })).rejects.toThrow(/Seite/)
    await expect(addPageComment(pdf.id, 'x', { board: '_page', x: 1, y: 1, anchor: 'page:0' })).rejects.toThrow(/Seite/)
    const c = await addPageComment(pdf.id, 'Zahl prüfen', { board: '_page', x: 72.4, y: 100, anchor: 'page:3', target: 'Seite 3' })
    expect(c.pin?.anchor).toBe('page:3')
    expect(sent.at(-1)).toContain('Seite 3 des PDFs, Stelle x 72 / y 100 pt')
    expect(designCommentsForTool(projectId, pdf.id, false)).toContain('PDF page 3 · x 72 / y 100 pt')
    expect(Buffer.from(pdfData(pdf.id)).toString()).toContain('%PDF')
    expect(() => pdfData(md.id)).toThrow(/Kein PDF/)
  })

  it('pins on plain HTML pages: spot, text to the harness, only for HTML without design', async () => {
    const page = publishArtifact({ projectId, threadId: null }, { title: 'Landingpage', html: '<!DOCTYPE html><html><body><h1>Hallo</h1></body></html>' })
    const n0 = sent.length
    const c = await addPageComment(page.id, 'Überschrift größer', { board: '_page', x: 120.4, y: -5, anchor: 'x', target: 'h1 „Hallo“' })
    expect(c.pin).toEqual({ board: '_page', x: 120, y: 0, anchor: null, target: 'h1 „Hallo“' })
    expect(sent.length).toBe(n0 + 1)
    expect(sent.at(-1)).toContain('auf der Seite')
    expect(sent.at(-1)).toContain('artifact_update')
    expect(sent.at(-1)).not.toContain('board_id')
    expect(designCommentsForTool(projectId, page.id, false)).toContain('Page · x 120 / y 0')
    expect(resolveDesignCommentForTool(projectId, page.id, c.id, 'größer gemacht')).toMatch(/resolved/)
    const d = make()
    await expect(addPageComment(d.id, 'x', { board: '_page', x: 1, y: 1 })).rejects.toThrow(/nur auf HTML-Seiten/)
    await expect(addPageComment(make().id, 'x', { board: '_page', x: 1, y: 1 })).rejects.toThrow(/Markdown, PDFs/)
    const html = withPagePins('<html><body><p>a</p></body></html>')
    expect(html.indexOf(EDITOR_MARK)).toBeLessThan(html.indexOf('</body>'))
    expect(html).toContain('__lsPins')
    // Both inserted scripts must parse (shared pin part inserted)
    const scripts = (h: string) => [...h.matchAll(/<script data-ls-editor>([\s\S]*?)<\/script>/g)].map((m) => m[1])
    const all = [...scripts(html), ...scripts(withEditor('<html><body></body></html>'))]
    expect(all).toHaveLength(2)
    for (const src of all) {
      expect(() => new Function(src)).not.toThrow()
      expect(src).toContain('function drawPins')
    }
  })
})

describe('layout of a design on another computer', () => {
  const board = (i: number, more: Partial<DesignBoard> = {}): DesignBoard => ({ id: `s${i}`, name: `S${i}`, group: null, width: 1440, height: 900, ...more })
  it('wraps many boards into rows instead of one endless row', () => {
    const boards = Array.from({ length: 23 }, (_, i) => board(i))
    const at = [...designOverviewLayout(boards).values()]
    expect(Math.max(...at.map((p) => p.x)) + 1440).toBeLessThan(10_000)
    expect(new Set(at.map((p) => `${p.x}/${p.y}`)).size).toBe(23)
    expect(at[1].x).toBeGreaterThan(at[0].x)
    // room for the titles between the rows
    const rows = [...new Set(at.map((p) => p.y))]
    expect(rows[1] - rows[0] - 900).toBeGreaterThan(300)
  })
  it('leaves arranged canvases as they are', () => {
    const boards = [board(1, { x: 5, y: 7 }), board(2)]
    expect(designOverviewLayout(boards)).toEqual(designLayout(boards))
  })
})
