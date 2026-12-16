// Globale Suche (⌘K): Projekte, Threads, Docs (Titel/Inhalt), Artefakte; archivierte Projekte bleiben draußen.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { createDoc } from '../src/main/hub/docs'
import { scoreTitle, searchAll, searchTerms, snippetFor } from '../src/main/ipc/search-query'

let alpha: string
let archived: string

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-search-')), deviceName: 'Test' })
  const repo = getRepo()
  alpha = repo.createProject({ name: 'Alpha Rechnungen', path: '/tmp' }).id
  const beta = repo.createProject({ name: 'Beta', path: '/tmp' }).id
  archived = repo.createProject({ name: 'Altes Rechnungsarchiv', path: '/tmp' }).id
  repo.updateProject(archived, { archived: true })
  repo.createThread({ projectId: alpha, title: 'Rechnungsexport fixen', harness: 'codex', status: 'review' })
  repo.createThread({ projectId: beta, title: 'Landingpage überarbeiten', harness: 'claude-code', status: 'running' })
  repo.createThread({ projectId: archived, title: 'Rechnung alt', harness: 'codex', status: 'done' })
  createDoc(beta, 'Wochenbericht', 'Umsatz plus 8 %, zwei neue Kunden und ein offenes Ticket zur Rechnung.')
  createDoc(alpha, 'Größen-Notizen', 'Nichts weiter.')
  repo.addArtifact({ projectId: beta, threadId: null, title: 'Design-Entwurf Übersicht', kind: 'html', path: '/tmp/x.html' })
})

describe('Suche', () => {
  it('Begriffe und Punkte', () => {
    expect(searchTerms('  Rech  EXPORT ')).toEqual(['rech', 'export'])
    expect(scoreTitle('Rechnungsexport fixen', ['rech'])).toBe(3)
    expect(scoreTitle('Alpha Rechnungen', ['rech'])).toBe(2)
    expect(scoreTitle('Alpha Rechnungen', ['rech', 'xyz'])).toBe(0)
    expect(snippetFor('a b c Rechnung d', ['rechnung'], 2)).toBe('…c Rechnung d')
    expect(snippetFor('nichts', ['rechnung'])).toBeNull()
  })

  it('findet über alle Arten, Titel vor Inhalt, ohne archivierte Projekte', () => {
    const hits = searchAll('rechnung')
    const kinds = hits.map((h) => `${h.kind}:${h.title}`)
    expect(kinds).toContain('project:Alpha Rechnungen')
    expect(kinds).toContain('thread:Rechnungsexport fixen')
    expect(kinds).toContain('doc:Wochenbericht')
    expect(hits.some((h) => h.projectId === archived)).toBe(false)
    const doc = hits.find((h) => h.kind === 'doc')!
    expect(doc.snippet).toContain('Rechnung')
    expect(doc.projectName).toBe('Beta')
    // Titeltreffer stehen vor dem reinen Inhaltstreffer
    expect(hits.indexOf(doc)).toBe(hits.length - 1)
  })

  it('Umlaute, Groß-/Kleinschreibung, Artefakte, Limit', () => {
    expect(searchAll('ÜBER').map((h) => h.title)).toEqual(expect.arrayContaining(['Landingpage überarbeiten', 'Design-Entwurf Übersicht']))
    expect(searchAll('größen')[0]).toMatchObject({ kind: 'doc', title: 'Größen-Notizen', projectId: alpha })
    expect(searchAll('', { limit: 2 })).toHaveLength(2)
    expect(searchAll('')[0].kind).toBe('project')
    expect(searchAll('gibtesnicht')).toEqual([])
  })
})
