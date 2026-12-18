// Daten für die Artefakt-Karte im Verlauf: was angelegt/geändert wurde, in welchem Projekt es jetzt liegt,
// bei Designs die Boards (für Board-Verweise im Text). null = gelöscht. Die Miniatur kommt getrennt (hub.artifacts.thumbnail).
import type { ArtifactCardInfo } from '@shared/api/hub'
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
      /* Design unlesbar: Karte zeigt es trotzdem, nur ohne Boards */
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
    slides,
    ...(whiteboard ? { whiteboard, notes } : {}),
    boards
  }
}
