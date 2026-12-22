// Per-artifact permissions: block saving locally when this account may only read or comment on a doc/design/whiteboard
// of a shared project. The server enforces the block (it does not accept the change); here it only prevents
// a version from being created locally that never goes out and gets overwritten on the next sync.
// The check is set once in the app (registerShareIpc); tests with multiple engines set none.
import type { DocKey } from './collab-local'
import { t } from '@shared/i18n'

type Check = (projectId: string, doc: DocKey) => 'viewer' | 'commenter' | null
let check: Check = () => null

export function setArtifactGuard(c: Check | null): void {
  check = c ?? (() => null)
}

/** Restriction on an artifact (null = free) */
export function artifactRestriction(projectId: string | null | undefined, doc: DocKey): 'viewer' | 'commenter' | null {
  return projectId ? check(projectId, doc) : null
}

/** Throws with an understandable message if the artifact may only be read/commented on here */
export function assertArtifactWritable(projectId: string | null | undefined, doc: DocKey): void {
  const r = artifactRestriction(projectId, doc)
  if (r === 'viewer') throw new Error(t('You can only view this artifact in this shared project'))
  if (r === 'commenter') throw new Error(t('You can only comment on this artifact in this shared project, not edit it'))
}

/** Commenting: "Read only" (on the artifact or reader role in the project) blocks it, "Comment only" does not */
export function assertCanComment(projectId: string | null | undefined, doc: DocKey): void {
  if (artifactRestriction(projectId, doc) === 'viewer') throw new Error(t('You can only view this artifact in this shared project – commenting is not allowed'))
}

// Who am I in a project (account, only for synced projects) and may I delete others' comments
// (owner/admin in the space; local and private: yes). Set in registerShareIpc; tests set it themselves.
// guest: guest in the space (live pages then get no capabilities)
type Authority = (projectId: string) => { me: string | null; moderator: boolean; guest?: boolean }
let authority: Authority = () => ({ me: null, moderator: true })

export function setCommentAuthority(a: Authority | null): void {
  authority = a ?? (() => ({ me: null, moderator: true }))
}

export function commentAuthority(projectId: string | null | undefined): { me: string | null; moderator: boolean; guest?: boolean } {
  return projectId ? authority(projectId) : { me: null, moderator: true }
}

/** Own comment? Without an account on the comment: created here (or from own devices) */
export function ownComment(author: string | null | undefined, me: string | null): boolean {
  return !author || author === me
}
