import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ protocol: {} }))
const { resolveArtifactFile } = await import('../src/main/artifact-protocol')

describe('Artifact scheme', () => {
  const root = '/data/artifacts'
  const lookup = (id: string) => (id === 'art_x' ? { path: 'prj_1/art_x/index.html' } : null)
  it('serves index.html and files next to it', () => {
    expect(resolveArtifactFile('leitstand-artifact://art_x/', root, lookup)).toBe('/data/artifacts/prj_1/art_x/index.html')
    expect(resolveArtifactFile('leitstand-artifact://art_x/style.css', root, lookup)).toBe('/data/artifacts/prj_1/art_x/style.css')
  })
  it('prevents escaping from the artifact folder', () => {
    // %2e%2e is already normalized by the URL parser → stays in the artifact folder
    expect(resolveArtifactFile('leitstand-artifact://art_x/%2e%2e/%2e%2e/leitstand.db', root, lookup)).toBe('/data/artifacts/prj_1/art_x/leitstand.db')
    expect(resolveArtifactFile('leitstand-artifact://art_x/..%2F..%2Fx', root, lookup)).toBeNull()
    expect(resolveArtifactFile('leitstand-artifact://unbekannt/', root, lookup)).toBeNull()
  })
  it('HTML draft: boards/seite.html is the page, boards/<x> sits next to it, no escape', () => {
    const draft = (id: string) => (id === 'art_d' ? { path: 'prj_1/art_d/v1/index.html', draft: true } : null)
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/seite.html', root, draft)).toBe('/data/artifacts/prj_1/art_d/v1/index.html')
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/bild.png', root, draft)).toBe('/data/artifacts/prj_1/art_d/v1/bild.png')
    expect(resolveArtifactFile('leitstand-artifact://art_d/boards/..%2F..%2Fx', root, draft)).toBeNull()
    // in a real design boards/ remains a folder
    expect(resolveArtifactFile('leitstand-artifact://art_x/boards/seite.html', root, lookup)).toBe('/data/artifacts/prj_1/art_x/boards/seite.html')
  })
})
