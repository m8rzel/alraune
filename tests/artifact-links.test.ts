import { describe, expect, it } from 'vitest'
import { artifactLink, parseArtifactLink, stripArtifactLinks } from '../src/shared/artifact-links'

describe('Artifact links', () => {
  it('build and read, with board', () => {
    expect(artifactLink('art_1')).toBe('leitstand://artifact/art_1')
    expect(parseArtifactLink(artifactLink('art_1', 'login'))).toEqual({ artifactId: 'art_1', boardId: 'login' })
    expect(parseArtifactLink('leitstand://artifact/art_1')).toEqual({ artifactId: 'art_1', boardId: null })
  })
  it('foreign or broken addresses → null, broken board is dropped', () => {
    expect(parseArtifactLink('https://example.com')).toBeNull()
    expect(parseArtifactLink('leitstand://artifact/../etc')).toBeNull()
    expect(parseArtifactLink(null)).toBeNull()
    expect(parseArtifactLink('leitstand://artifact/art_1?board=a/b')).toEqual({ artifactId: 'art_1', boardId: null })
  })
  it('for text without Markdown only the title', () => {
    expect(stripArtifactLinks('Fertig: [Login-Design](leitstand://artifact/art_1?board=login) steht.')).toBe('Fertig: Login-Design steht.')
    expect(stripArtifactLinks('Siehe <leitstand://artifact/art_2>.')).toBe('Siehe .')
    expect(stripArtifactLinks('[Doku](https://x.de)')).toBe('[Doku](https://x.de)')
  })
})
