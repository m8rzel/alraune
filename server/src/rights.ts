// Rechte je Artefakt (Doc, Design, Whiteboard) innerhalb eines geteilten Projekts. Vertrag: packages/protocol/src/wire-share.ts
// (Abschnitt „Rechte je Artefakt“). Der Server sieht nur die Artefakt-Marke in der Yjs-Kennung, nie welches Artefakt.
// Durchgesetzt wird nur das Schreiben – Lesen lässt sich innerhalb eines Projekts nicht einschränken (gleicher Schlüssel).
import type { FastifyInstance } from 'fastify'
import {
  ARTIFACT_ALL,
  COMPACTABLE_PREFIX,
  ROLE_RANK,
  commentTagOf,
  crdtTagOf,
  storeAdminTagOf,
  isArtifactTag,
  type ArtifactRightWire,
  type ArtifactRole,
  type SpaceRole,
} from '@alraune/protocol'
import { bodyOf, forbidden, id, invalid, notFound, oneOf, type RouteContext } from './http'
import type { ObjectRightRow, Store } from './store/types'

const ARTIFACT_ROLES: ArtifactRole[] = ['viewer', 'commenter']
const ACCOUNT = /^[A-Za-z0-9_:-]{1,160}$/
/** Höchstzahl Einschränkungen je Objekt (Schutz vor Aufblähen) */
const MAX_RIGHTS = 2000

const wire = (r: ObjectRightRow): ArtifactRightWire => ({ tag: r.tag, account: r.account_id, role: r.role })

/** owner und admin verwalten die Rechte und sind selbst nicht einschränkbar */
const exempt = (role: SpaceRole): boolean => ROLE_RANK[role] >= ROLE_RANK.admin

/** Rollen im Bereich, die nur Kommentar-Einträge schreiben dürfen (wire-share.ts, COMMENT_ENTRY_PREFIX) */
const COMMENT_ONLY_ROLES: SpaceRole[] = ['commenter', 'guest']

/**
 * Darf diese Rolle im Bereich überhaupt anhängen? owner/admin/editor alles; commenter/guest nur Kommentar-Einträge (mit
 * Marke); viewer nichts. Wirft 403.
 */
export function checkSpaceWrite(role: SpaceRole, entryIds: string[]): void {
  if (ROLE_RANK[role] >= ROLE_RANK.editor) return
  if (!COMMENT_ONLY_ROLES.includes(role)) throw forbidden('Nur Lesezugriff in diesem Bereich')
  if (entryIds.some((e) => commentTagOf(e) === null)) throw forbidden('In diesem Bereich darfst du nur kommentieren')
}

/**
 * Speicher von Live-Seiten, der nur Admins gehört (yjs-s, wire-share.ts): anhängen und verdichten nur owner/admin.
 * Wirft 403.
 */
export function checkStoreAdminWrite(role: SpaceRole, entryIds: string[]): void {
  if (exempt(role)) return
  // genau die Form mit Marke: ältere Yjs-Kennungen ('yjs-' + 22 Zeichen) beginnen zufällig auch mit 'yjs-s'
  if (entryIds.some((e) => storeAdminTagOf(e) !== null)) throw forbidden('Diesen Speicher dürfen nur Besitzer und Admins ändern')
}

/**
 * Darf dieses Konto diese Einträge anhängen bzw. diese Kennungen verdichten? Wirft 403, wenn eine Yjs-Kennung die Marke
 * eines Artefakts trägt, an dem das Konto (oder '*') nur lesen/kommentieren darf – oder eine Yjs-Kennung ohne Marke ist,
 * während das Konto an irgendeinem Artefakt des Objekts eingeschränkt ist (sonst ließe sich die Sperre mit einer
 * markenlosen Kennung umgehen). Kommentar-Kennungen: abgelehnt nur an Marken mit 'viewer' („Nur lesen“).
 * Gewöhnliche Datensätze (Projekt, Thread, Nachricht) betrifft das nicht.
 */
export async function checkArtifactWrite(store: Store, objectId: string, accountId: string, role: SpaceRole, entryIds: string[]): Promise<void> {
  if (exempt(role)) return
  const rows = (await store.listObjectRights(objectId)).filter((r) => r.account_id === accountId || r.account_id === ARTIFACT_ALL)
  if (rows.length === 0) return
  const restricted = new Set(rows.map((r) => r.tag))
  const readOnly = new Set(rows.filter((r) => r.role === 'viewer').map((r) => r.tag))
  for (const e of entryIds) {
    const ctag = commentTagOf(e)
    if (ctag !== null) {
      if (readOnly.has(ctag)) throw forbidden('An diesem Artefakt hast du nur Leserecht – Kommentieren ist nicht erlaubt')
      continue
    }
    if (!e.startsWith(COMPACTABLE_PREFIX)) continue
    const tag = crdtTagOf(e)
    if (tag === null) throw forbidden('Änderungen an Docs und Designs brauchen eine aktuelle App-Version (Artefakt-Rechte in diesem Projekt)')
    if (restricted.has(tag)) throw forbidden('An diesem Artefakt hast du nur Lese- oder Kommentierrecht')
  }
}

export function registerRightsRoutes(app: FastifyInstance, rc: RouteContext): void {
  const { store, hub } = rc
  const auth = { preHandler: rc.requireAuth }

  app.get<{ Params: { id: string } }>('/v1/objects/:id/rights', auth, async (req) => {
    const accountId = rc.ctx(req).accountId
    const { o, m } = await rc.objectFor(id(req.params.id, 'Objekt-ID'), accountId)
    const rows = await store.listObjectRights(o.id)
    // Wer nicht verwaltet, sieht nur, was ihn betrifft (keine Konto-Kennungen anderer Mitglieder)
    const visible = exempt(m.role) ? rows : rows.filter((r) => r.account_id === accountId || r.account_id === ARTIFACT_ALL)
    return visible.map(wire)
  })

  app.put<{ Params: { id: string } }>('/v1/objects/:id/rights', auth, async (req) => {
    const accountId = rc.ctx(req).accountId
    const { o, m } = await rc.objectFor(id(req.params.id, 'Objekt-ID'), accountId)
    if (!exempt(m.role)) throw forbidden('Nur owner und admin legen Rechte an einzelnen Artefakten fest')
    if (m.kind === 'private') throw forbidden('Private Bereiche haben keine weiteren Mitglieder')
    const b = bodyOf(req)
    if (!isArtifactTag(b.tag)) throw invalid('Ungültige Artefakt-Marke')
    const tag = b.tag
    const target = typeof b.account === 'string' && (b.account === ARTIFACT_ALL || ACCOUNT.test(b.account)) ? b.account : null
    if (!target) throw invalid('Ungültige Konto-ID')
    const role = b.role === null ? null : oneOf(b.role, ARTIFACT_ROLES, 'Rolle')
    const members = await store.listMembers(o.space_id)
    if (target !== ARTIFACT_ALL) {
      const t = members.find((x) => x.account_id === target)
      if (!t) throw notFound('Kein Mitglied dieses Bereichs')
      if (role !== null && exempt(await rc.effectiveRole(m, t.role, t.account_id))) throw forbidden('owner und admin lassen sich an einzelnen Artefakten nicht einschränken')
    }
    if (role !== null && (await store.listObjectRights(o.id)).length >= MAX_RIGHTS) throw invalid('Zu viele Einschränkungen an diesem Projekt')
    await store.setObjectRight(o.id, tag, target, role)
    hub.push(members.map((x) => x.account_id), { type: 'spaces', reason: 'rights' })
    const rows = await store.listObjectRights(o.id)
    return rows.map(wire)
  })
}
