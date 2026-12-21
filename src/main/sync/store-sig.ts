// Einträge im Speicher von Live-Seiten (artifact_store) in geteilten Bereichen signieren und beim Eintreffen prüfen.
// Signiert wird mit dem Signaturschlüssel der Identität dessen, der zuletzt geändert hat („by“):
//   "alraune-store-v1\n" + Projekt + "\n" + Artefakt + "\n" + Bereich + "\n" + Pfad + "\n" + owner + "\n" + by + "\n" + at
//   + "\n" + (deleted ? "1" : "0") + "\n" + BLAKE2b-256(kanonisches JSON von data)
// Mit Bereich (store/storeadmin), damit eine Signatur nicht zwischen den Dokumenten wandern kann.
// Ehrlich: Das schützt vor Fälschen und vor dem Überschreiben fremder owner-Einträge durch andere Mitglieder; der Server
// sieht davon nichts (Inhalte sind verschlüsselt) – Empfänger prüfen (docs/CRYPTO.md).
import type { Sodium } from '@protocol'
import { b64, unb64, utf8 } from '@protocol'
import type { StoreRecord } from '@shared/api/runtime'
import type { Repo } from '../db/repo'
import { canonical } from './collab-model'

const PREFIX = 'alraune-store-v1\n'

export function storeSigBytes(s: Sodium, projectId: string, artifactId: string, scope: string, path: string, r: StoreRecord): Uint8Array {
  const head = utf8(`${PREFIX}${projectId}\n${artifactId}\n${scope}\n${path}\n${r.owner}\n${r.by ?? ''}\n${r.at}\n${r.deleted ? '1' : '0'}\n`)
  const hash = s.crypto_generichash(32, utf8(canonical(r.data ?? {})), null)
  const out = new Uint8Array(head.length + hash.length)
  out.set(head, 0)
  out.set(hash, head.length)
  return out
}

export function verifyStoreSig(s: Sodium, key: Uint8Array, projectId: string, artifactId: string, scope: string, path: string, r: StoreRecord): boolean {
  if (typeof r.sig !== 'string' || !r.sig) return false
  try {
    return s.crypto_sign_verify_detached(unb64(r.sig), storeSigBytes(s, projectId, artifactId, scope, path, r), key)
  } catch {
    return false
  }
}

/**
 * Eigene, noch nicht signierte Einträge eines Projekts signieren (vor dem Senden). Verändert nur den Wert (sig), nicht
 * updated_at. Liefert die Zahl der signierten Einträge.
 */
export function stampStoreRecords(s: Sodium, repo: Repo, projectId: string, account: string, signSecret: Uint8Array): number {
  const rows = repo.db
    .prepare(
      `SELECT s.artifact_id AS artifact_id, s.path AS path, s.scope AS scope, s.value AS value FROM artifact_store s JOIN artifacts a ON a.id = s.artifact_id
       WHERE a.project_id = ? AND s.scope <> 'private'`
    )
    .all(projectId) as { artifact_id: string; path: string; scope: string; value: string }[]
  const up = repo.db.prepare('UPDATE artifact_store SET value = ? WHERE artifact_id = ? AND path = ? AND value = ?')
  let n = 0
  repo.db.transaction(() => {
    for (const r of rows) {
      let rec: StoreRecord
      try {
        rec = JSON.parse(r.value) as StoreRecord
      } catch {
        continue
      }
      // „local“: vor der Anmeldung entstanden – gehört dieser Person
      if (rec.by === 'local') rec = { ...rec, by: account, ...(rec.owner === 'local' ? { owner: account } : {}) }
      if (rec.by !== account || rec.sig) continue
      const sig = b64(s.crypto_sign_detached(storeSigBytes(s, projectId, r.artifact_id, r.scope, r.path, rec), signSecret))
      up.run(JSON.stringify({ ...rec, sig }), r.artifact_id, r.path, r.value)
      n++
    }
  })()
  return n
}

export type StoreVerdict = 'accept' | 'reject' | 'later'

/** Mitglied eines Bereichs, wie die Engine es kennt (Signaturschlüssel und Rolle) */
export interface StoreMember {
  key: Uint8Array | null
  role: string
}

const ADMIN = new Set(['owner', 'admin'])
const WRITERS = new Set(['owner', 'admin', 'editor'])

/**
 * Eingetroffenen Eintrag prüfen (nur geteilte Bereiche). rule = Schreibregel der Sammlung nach der aktuellen Fassung
 * (null: unbekannt – dann wie interact). prev = lokaler Stand (auch Grabstein).
 *  - Signatur von „by“ muss passen; unbekannter Schlüssel → später erneut (Mitgliederliste unvollständig)
 *  - ohne Signatur (ältere App): nur neue Einträge in gewöhnlichen Sammlungen, nie Überschreiben
 *  - nur Neueres als der lokale Stand (kein Wiedereinspielen alter, gültig signierter Fassungen)
 *  - by muss schreiben dürfen; admin-Sammlungen nur owner/admin; owner-Sammlungen: owner bleibt, nur owner oder admin
 */
export function checkIncomingStore(
  s: Sodium,
  ctx: { projectId: string; artifactId: string; scope: string; path: string; rule: string | null; me: string | null; complete: boolean; now?: number },
  next: StoreRecord,
  prev: StoreRecord | null,
  memberOf: (account: string) => StoreMember | undefined
): StoreVerdict {
  // nur Neueres – bei gleicher Zeit nur die signierte Fassung einer unsignierten (Signieren ändert at nicht)
  if (prev && Date.parse(next.at) <= Date.parse(prev.at) && !(Date.parse(next.at) === Date.parse(prev.at) && next.sig && !prev.sig)) return 'reject'
  // Zeit aus der Zukunft (mehr als ein Tag): sonst ließe sich der Eintrag nie mehr ändern
  if (Date.parse(next.at) > (ctx.now ?? Date.now()) + 86_400_000) return 'reject'
  const m = typeof next.by === 'string' ? memberOf(next.by) : undefined
  if (!next.sig) {
    if (prev || ctx.scope === 'storeadmin' || ctx.rule === 'admin' || ctx.rule === 'owner' || next.deleted) return 'reject'
    // nie unsigniert unter eigenem Namen bzw. „local“ – sonst signierte dieses Gerät fremde Einträge als eigene
    if (next.by === 'local' || next.owner === 'local' || (ctx.me && (next.by === ctx.me || next.owner === ctx.me))) return 'reject'
    return 'accept'
  }
  // Unbekanntes Konto: nur bei unvollständiger Mitgliederliste später erneut, sonst verworfen (kein Dauer-Warten)
  if (!m) return ctx.complete ? 'reject' : 'later'
  if (!m.key) return 'later'
  if (!verifyStoreSig(s, m.key, ctx.projectId, ctx.artifactId, ctx.scope, ctx.path, next)) return 'reject'
  if (!WRITERS.has(m.role)) return 'reject'
  if ((ctx.scope === 'storeadmin' || ctx.rule === 'admin') && !ADMIN.has(m.role)) return 'reject'
  if (ctx.rule === 'owner') {
    if (prev && next.owner !== prev.owner) return 'reject'
    if (!prev && next.owner !== next.by) return 'reject'
    if (next.by !== next.owner && !ADMIN.has(m.role)) return 'reject'
  }
  return 'accept'
}
