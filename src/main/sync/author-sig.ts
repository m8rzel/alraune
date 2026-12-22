// Sign and verify author info in shared spaces (Ed25519 with the identity's signing key, libsodium).
// Signed is: "alraune-author-v1\n" + message + "\n" + project + "\n" + account + "\n" + BLAKE2b-256(content).
// The email is display only and not part of the signature (see docs/CRYPTO.md).
import { sharedContent } from '@shared/attachments'
import type { Sodium } from '@protocol'
import { b64, unb64, utf8 } from '@protocol'
import type { Repo } from '../db/repo'

export type AuthorVerdict = 'verified' | 'unverifiable' | 'invalid'

const PREFIX = 'alraune-author-v1\n'

export function authorSigBytes(s: Sodium, messageId: string, projectId: string, author: string, content: string): Uint8Array {
  const head = utf8(`${PREFIX}${messageId}\n${projectId}\n${author}\n`)
  const hash = s.crypto_generichash(32, utf8(content), null)
  const out = new Uint8Array(head.length + hash.length)
  out.set(head, 0)
  out.set(hash, head.length)
  return out
}

/** Signer for stampAuthors: synchronous as soon as libsodium is loaded */
export interface AuthorSigner {
  sign(messageId: string, projectId: string, content: string): string
  valid(messageId: string, projectId: string, content: string, sig: unknown): boolean
}

export function authorSigner(s: Sodium, account: string, signSecret: Uint8Array, signPublic: Uint8Array): AuthorSigner {
  return {
    sign: (id, pid, content) => b64(s.crypto_sign_detached(authorSigBytes(s, id, pid, account, content), signSecret)),
    valid: (id, pid, content, sig) => verifyAuthorSig(s, signPublic, id, pid, account, content, sig)
  }
}

export function verifyAuthorSig(s: Sodium, signPublic: Uint8Array, messageId: string, projectId: string, author: string, content: string, sig: unknown): boolean {
  if (typeof sig !== 'string' || !sig) return false
  try {
    return s.crypto_sign_verify_detached(unb64(sig), authorSigBytes(s, messageId, projectId, author, content), signPublic)
  } catch {
    return false
  }
}

/**
 * Verdict for a message. Without a known key of the author or without a signature (older messages): not verifiable.
 * Signature present, key known, but does not match the content: invalid (forged or modified afterwards).
 */
export function authorVerdict(
  s: Sodium,
  m: { id: string; project_id: string; content: string; meta: Record<string, unknown> },
  keyOf: (account: string) => string | null | undefined
): AuthorVerdict {
  const author = m.meta.author
  if (typeof author !== 'string' || !author) return 'unverifiable'
  const sig = m.meta.author_sig
  if (typeof sig !== 'string' || !sig) return 'unverifiable'
  const pub = keyOf(author)
  if (!pub) return 'unverifiable'
  let key: Uint8Array
  try {
    key = unb64(pub)
  } catch {
    return 'unverifiable'
  }
  return verifyAuthorSig(s, key, m.id, m.project_id, author, m.content, sig) ? 'verified' : 'invalid'
}

/** Verdicts for all messages of a project that carry an author (person messages only: only there does the UI show it) */
export function projectAuthorVerdicts(s: Sodium, repo: Repo, projectId: string, keyOf: (account: string) => string | null | undefined): Record<string, AuthorVerdict> {
  const rows = repo.db
    .prepare("SELECT id, project_id, kind, content, meta FROM messages WHERE project_id = ? AND role = 'user' AND meta LIKE '%\"author\"%'")
    .all(projectId) as { id: string; project_id: string; kind: string; content: string; meta: string }[]
  const out: Record<string, AuthorVerdict> = {}
  for (const r of rows) {
    let meta: Record<string, unknown>
    try {
      meta = JSON.parse(r.meta || '{}') as Record<string, unknown>
    } catch {
      continue
    }
    if (typeof meta.author !== 'string') continue
    // Signed is the shared version (without local paths) – that way it matches on all devices
    out[r.id] = authorVerdict(s, { id: r.id, project_id: r.project_id, content: sharedContent(r.kind, r.content), meta }, keyOf)
  }
  return out
}
