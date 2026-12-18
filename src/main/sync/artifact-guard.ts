// Rechte je Artefakt: Speichern lokal sperren, wenn dieses Konto an einem Doc/Design/Whiteboard eines geteilten Projekts
// nur lesen oder kommentieren darf. Die Sperre setzt der Server durch (er nimmt die Änderung nicht an); hier verhindert
// sie nur, dass lokal eine Fassung entsteht, die nie hinausgeht und beim nächsten Abgleich überschrieben wird.
// Gesetzt wird die Prüfung einmal in der App (registerShareIpc); Tests mit mehreren Engines setzen keine.
import type { DocKey } from './collab-local'

type Check = (projectId: string, doc: DocKey) => 'viewer' | 'commenter' | null
let check: Check = () => null

export function setArtifactGuard(c: Check | null): void {
  check = c ?? (() => null)
}

/** Einschränkung an einem Artefakt (null = frei) */
export function artifactRestriction(projectId: string | null | undefined, doc: DocKey): 'viewer' | 'commenter' | null {
  return projectId ? check(projectId, doc) : null
}

/** Wirft mit verständlicher Meldung, wenn das Artefakt hier nur gelesen/kommentiert werden darf */
export function assertArtifactWritable(projectId: string | null | undefined, doc: DocKey): void {
  const r = artifactRestriction(projectId, doc)
  if (r === 'viewer') throw new Error('Dieses Artefakt darfst du in diesem geteilten Projekt nur lesen')
  if (r === 'commenter') throw new Error('Dieses Artefakt darfst du in diesem geteilten Projekt nur kommentieren, nicht bearbeiten')
}
