// Designs: mehrseitige Artefakte (Boards) – Anlegen, Lesen, Ändern als Versionen, Sperren, Wiederherstellen, Protokoll mit Version.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getCtx, getRepo, initContext } from '../src/main/context'
import { setDispatcherForTests } from '../src/main/hub/dispatch'
import { boardIdFor, changeDesign, parseManifest, readBoardHtml, readDesign } from '../src/main/hub/design'
import { addComment, artifactCommentText, getHubArtifact, listVersions, readArtifactText, restoreVersion, uploadVersion, versionPreview } from '../src/main/hub/library'
import { duplicateArtifact } from '../src/main/hub/library-browse'
import { changeDesignForTool, createDesignForTool, readArtifactForTool, readDesignForTool, updateArtifactForTool } from '../src/main/mcp/tools'
import { resolveArtifactFile } from '../src/main/artifact-protocol'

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
  it('Anlegen: v1-Ordner mit Manifest, Boards und Übersicht; erkennbar als Design', () => {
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
    expect(readArtifactForTool(projectId, a.id)).toContain('Design, Version 1')
  })

  it('Ändern: Board ersetzen, hinzufügen, umbenennen, verschieben – je eine Version, IDs bleiben', () => {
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

  it('Grenzen: unbekanntes Board, letztes Board, doppelte Reihenfolge, falsche Größe', () => {
    const a = make()
    expect(() => changeDesign(a.id, { setHtml: [{ id: 'gibtsnicht', html: page('x') }] })).toThrow(/gibt es nicht/)
    expect(() => changeDesign(a.id, { remove: ['startseite', 'login', 'registrierung'] })).toThrow(/mindestens ein Board/)
    expect(() => changeDesign(a.id, { order: ['login', 'login'] })).toThrow(/doppelt/)
    expect(() => changeDesign(a.id, { update: [{ id: 'login', width: 10 }] })).toThrow(/120 und 8000/)
    expect(readDesign(a.id).version).toBe(1)
    expect(() => parseManifest('{"format":"x"}')).toThrow()
    expect(boardIdFor('Über uns & Kontakt', new Set())).toBe('uber-uns-kontakt')
  })

  it('Sperre: artifact_update und Datei-Upload zerstören ein Design nicht', () => {
    const a = make()
    expect(() => updateArtifactForTool({ projectId, threadId: null }, a.id, { html: page('x') })).toThrow(/design_set_board/)
    expect(() => uploadVersion(a.id, join(root(), a.path))).toThrow(/Design/)
    expect(() => readArtifactText(a.id)).toThrow(/design_read/)
    expect(getHubArtifact(a.id).isDesign).toBe(true)
    expect(artifactCommentText(getRepo().getArtifact(a.id)!, 'Logo größer')).toContain('design_set_board')
  })

  it('Wiederherstellen und Duplizieren nehmen den ganzen Ordner mit', () => {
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

  it('Ältere Version: Vorschau über @v<n> im Schema, Protokoll löst die Version auf', () => {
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

  it('Kommentar zu einem Design geht mit den Design-Werkzeugen an den Projekt-Chat', async () => {
    const a = make()
    sent.length = 0
    await addComment(a.id, 'Seite Kontakt ergänzen')
    expect(sent[0]).toMatch(/design_read.*design_add_board/)
  })
})
