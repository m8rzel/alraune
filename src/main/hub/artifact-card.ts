// Data for the artifact card in the transcript: what was created/changed, which project it now lives in,
// and for designs the boards (for board references in the text). null = deleted. The thumbnail comes separately (hub.artifacts.thumbnail).
import type { ArtifactCardInfo } from '@shared/api/hub'
import { isModelArtifact } from '../cad/models'
import { getRepo } from '../context'
import { readDesign } from './design'
import { designDirOf } from './library'

export function artifactCardInfo(id: string): ArtifactCardInfo | null {
  const repo = getRepo()
  const a = repo.getArtifact(id)
  if (!a) return null
  let boards: ArtifactCardInfo['boards'] = []
  let slides = false
  let whiteboard = false
  let notes = 0
  const isDesign = !!designDirOf(a.kind, a.path)
  if (isDesign) {
    try {
      const v = readDesign(a.id)
      boards = v.manifest.boards.map((b) => ({ id: b.id, name: b.name }))
      slides = v.manifest.mode === 'slides'
      whiteboard = v.manifest.mode === 'whiteboard'
      notes = v.manifest.notes?.length ?? 0
    } catch {
      /* Design unreadable: the card still shows it, just without boards */
    }
  }
  return {
    id: a.id,
    title: a.title,
    projectId: a.projectId,
    projectName: repo.getProject(a.projectId)?.name ?? '',
    kind: a.kind,
    version: a.version,
    isDesign,
    ...(isModelArtifact(a.kind, a.path) ? { isModel: true } : {}),
    slides,
    ...(whiteboard ? { whiteboard, notes } : {}),
    boards
  }
}
