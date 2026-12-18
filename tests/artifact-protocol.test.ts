import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {} }))
const { resolveArtifactFile } = await import('../src/main/artifact-protocol')

describe('Artefakt-Schema', () => {
  const root = '/data/artifacts'
  const lookup = (id: string) => (id === 'art_x' ? { path: 'prj_1/art_x/index.html' } : null)
  it('liefert index.html und Dateien daneben', () => {
    expect(resolveArtifactFile('leitstand-artifact://art_x/', root, lookup)).toBe('/data/artifacts/prj_1/art_x/index.html')
    expect(resolveArtifactFile('leitstand-artifact://art_x/style.css', root, lookup)).toBe('/data/artifacts/prj_1/art_x/style.css')
  })
  it('verhindert Ausbruch aus dem Artefakt-Ordner', () => {
    // %2e%2e normalisiert schon der URL-Parser → bleibt im Artefakt-Ordner
    expect(resolveArtifactFile('leitstand-artifact://art_x/%2e%2e/%2e%2e/leitstand.db', root, lookup)).toBe('/data/artifacts/prj_1/art_x/leitstand.db')
    expect(resolveArtifactFile('leitstand-artifact://art_x/..%2F..%2Fx', root, lookup)).toBeNull()
    expect(resolveArtifactFile('leitstand-artifact://unbekannt/', root, lookup)).toBeNull()
  })
  it('HTML-Entwurf: boards/seite.html ist die Seite, boards/<x> liegt daneben, kein Ausbruch', () => {
    const draft = (id: string) => (id === 'art_d' ? { path: 'prj_1/art_d/v1/index.html', draft: true } : null)
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/seite.html', root, draft)).toBe('/data/artifacts/prj_1/art_d/v1/index.html')
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/bild.png', root, draft)).toBe('/data/artifacts/prj_1/art_d/v1/bild.png')
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/..%2F..%2Fx', root, draft)).toBeNull()
    // in einem echten Design bleibt boards/ ein Ordner
    expect(resolveArtifactFile('leitstand-artifact://art_x/boards/seite.html', root, lookup)).toBe('/data/artifacts/prj_1/art_x/boards/seite.html')
  })
})
