import { describe, expect, it } from 'vitest'
import { artifactLink, parseArtifactLink, stripArtifactLinks } from '../src/shared/artifact-links'

describe('Artefakt-Verweise', () => {
  it('bauen und lesen, mit Board', () => {
    expect(artifactLink('art_1')).toBe('leitstand://artifact/art_1')
    expect(parseArtifactLink(artifactLink('art_1', 'login'))).toEqual({ artifactId: 'art_1', boardId: 'login' })
    expect(parseArtifactLink('leitstand://artifact/art_1')).toEqual({ artifactId: 'art_1', boardId: null })
  })
  it('fremde oder kaputte Adressen → null, kaputtes Board fällt weg', () => {
    expect(parseArtifactLink('https://example.com')).toBeNull()
    expect(parseArtifactLink('leitstand://artifact/../etc')).toBeNull()
    expect(parseArtifactLink(null)).toBeNull()
    expect(parseArtifactLink('leitstand://artifact/art_1?board=a/b')).toEqual({ artifactId: 'art_1', boardId: null })
  })
  it('für Text ohne Markdown nur der Titel', () => {
    expect(stripArtifactLinks('Fertig: [Login-Design](leitstand://artifact/art_1?board=login) steht.')).toBe('Fertig: Login-Design steht.')
    expect(stripArtifactLinks('Siehe <leitstand://artifact/art_2>.')).toBe('Siehe .')
    expect(stripArtifactLinks('[Doku](https://x.de)')).toBe('[Doku](https://x.de)')
  })
})
