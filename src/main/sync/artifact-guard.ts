// Rechte je Artefakt: Speichern lokal sperren, wenn dieses Konto an einem Doc/Design/Whiteboard eines geteilten Projekts
// nur lesen oder kommentieren darf. Die Sperre setzt der Server durch (er nimmt die Änderung nicht an); hier verhindert
// sie nur, dass lokal eine Fassung entsteht, die nie hinausgeht und beim nächsten Abgleich überschrieben wird.
// Gesetzt wird die Prüfung einmal in der App (registerShareIpc); Tests mit mehreren Engines setzen keine.
import type { DocKey } from './collab-local'
import { t } from '@shared/i18n'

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
  if (r === 'viewer') throw new Error(t('You can only view this artifact in this shared project'))
  if (r === 'commenter') throw new Error(t('You can only comment on this artifact in this shared project, not edit it'))
}

/** Kommentieren: „Nur lesen“ (am Artefakt oder Leserolle im Projekt) sperrt es, „Nur kommentieren“ nicht */
export function assertCanComment(projectId: string | null | undefined, doc: DocKey): void {
  if (artifactRestriction(projectId, doc) === 'viewer') throw new Error(t('You can only view this artifact in this shared project – commenting is not allowed'))
}

// Wer bin ich in einem Projekt (Konto, nur bei abgeglichenen Projekten) und darf ich fremde Kommentare löschen
// (Besitzer/Admin im Bereich; lokal und privat: ja). Gesetzt in registerShareIpc; Tests setzen es selbst.
// guest: Gast im Bereich (Live-Seiten bekommen dann keine Fähigkeiten)
type Authority = (projectId: string) => { me: string | null; moderator: boolean; guest?: boolean }
let authority: Authority = () => ({ me: null, moderator: true })

export function setCommentAuthority(a: Authority | null): void {
  authority = a ?? (() => ({ me: null, moderator: true }))
}

export function commentAuthority(projectId: string | null | undefined): { me: string | null; moderator: boolean; guest?: boolean } {
  return projectId ? authority(projectId) : { me: null, moderator: true }
}

/** Eigener Kommentar? Ohne Konto am Kommentar: hier entstanden (oder von eigenen Geräten) */
export function ownComment(author: string | null | undefined, me: string | null): boolean {
  return !author || author === me
}
