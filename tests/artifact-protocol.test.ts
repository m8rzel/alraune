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
})
