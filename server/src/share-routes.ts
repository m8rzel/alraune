// Teilen mit Personen und Links (Phase 2), Vertrag: packages/protocol/src/wire-share.ts.
// Der Server prüft Rollen, Signaturen der Freigaben und Schlüssel-Versionen – Inhalte und Schlüssel bleiben für ihn
// undurchsichtig. Die Web-Ansicht für Links (server/web) entschlüsselt im Browser; der Schlüssel steht nur im Fragment.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FastifyInstance, FastifyReply } from 'fastify'
import {
  ROLE_RANK,
  verifyGrant,
  type AccountLookup,
  type LinkWire,
  type MemberGrant,
  type MemberWire,
  type ObjectKeyWire,
  type SignerWire,
  type SpaceRole,
} from '@alraune/protocol'
import {
  EMAIL,
  ID,
  RECOVERY_PREFIX,
  HttpError,
  bodyOf,
  conflict,
  expired,
  forbidden,
  id,
  invalid,
  isoReq,
  iso,
  notFound,
  objectWire,
  oneOf,
  policiesOf,
  publicEmail,
  recoveryAccount,
  str,
  type Body,
  type RouteContext,
} from './http'
import type { AccountRow, LinkRow, MemberRow, MembershipRow, SpaceRow, Store } from './store/types'

const ROLES: SpaceRole[] = ['owner', 'admin', 'editor', 'commenter', 'guest', 'viewer']

/**
 * Gäste sehen genau ein Projekt: Hat ein Bereich einen Gast und schon ein (anderes) lebendes Objekt, nimmt er kein
 * weiteres auf. Prüfung vor dem Schreiben (nicht in derselben Transaktion) – der Client legt ohnehin je geteiltem
 * Projekt einen eigenen Bereich an; das hier verhindert nur, dass ein Gast später mehr zu sehen bekommt.
 */
export async function guestBlocksObject(store: Store, spaceId: string, objectId: string): Promise<boolean> {
  const members = await store.listMembers(spaceId)
  if (!members.some((x) => x.role === 'guest')) return false
  return (await store.listObjects(spaceId)).some((o) => o.id !== objectId && !Number(o.deleted))
}
/** Konto-IDs: UUIDs und Pseudo-Konten der Notfall-Identität (org-recovery:<org>) */
const ACCOUNT = /^[A-Za-z0-9_:-]{1,160}$/
/** Link-IDs sind Teil einer öffentlichen Adresse: lang genug, um nicht erraten zu werden */
const LINK_ID = /^[A-Za-z0-9_-]{16,64}$/
const LOOKUP_WINDOW_MS = 15 * 60_000
const LINK_BODY_WINDOW_MS = 10 * 60_000
/** Abfragen unbekannter Link-IDs je IP, danach 429 bis zum Ende des Fensters (gegen Durchprobieren) */
export const LINK_MISS_MAX = 30
export const LINK_MISS_WINDOW_MS = 10 * 60_000
/** Abrufe eines einzelnen Links je 10 Minuten über alle Adressen zusammen */
export const LINK_ID_MAX = 600

/**
 * Content-Security-Policy der Web-Ansicht: nur eigene Skripte (libsodium braucht WebAssembly), kein Nachladen von außen.
 * Board-HTML aus Designs läuft in <iframe sandbox srcdoc> (ohne Skripte, eigener Origin) und erbt diese Richtlinie:
 * deshalb Inline-Stile und data:-Bilder/-Schriften (eingebettete Bilder der Boards), aber nie Inline-Skripte und keine
 * fremden Adressen. frame-src/object-src nur blob:: die Web-Ansicht zeigt ein geteiltes PDF als blob:-Adresse im Rahmen
 * (Typ fest application/pdf, vorher auf %PDF- geprüft); Boards ohne Skripte können keine blob:-Adressen erzeugen und keine
 * fremden Seiten einbetten (srcdoc lädt nichts und bleibt erlaubt). frame-src 'self': der Rahmen für Seiten mit Skripten
 * (/l/assets/frame.html, eigene CSP FRAME_CSP, sandbox="allow-scripts" ohne allow-same-origin).
 */
export const LINK_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; " +
  "connect-src 'self'; frame-src 'self' blob:; object-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/**
 * CSP des Rahmens für geteilte Seiten mit Skripten (/l/assets/frame.html) – gilt auch für die per document.write
 * hineingeschriebene Seite. Wie die Vorschau der App (artifact-protocol.ts, OPEN_CSP): Inline-Skripte, data:/blob: und
 * alles über https (Bibliotheken von CDNs wie three.js, Schriften, Bilder, Texturen, Netz), aber keine Formulare, kein
 * <base>, keine eingebetteten Rahmen. Live-Seiten kommen nie mit Skripten in einen Link. Nur von der eigenen Web-Ansicht
 * einbettbar. Der Rahmen hat einen undurchsichtigen Origin (sandbox ohne allow-same-origin): er liest weder die Adresse
 * mit dem Schlüssel noch die Seite außen herum.
 */
export const FRAME_CSP =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval' https: data: blob:; style-src 'unsafe-inline' https: data:; " +
  "img-src https: data: blob:; font-src https: data:; media-src https: data: blob:; worker-src https: blob: data:; connect-src https: wss: data: blob:; " +
  "frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

export function parseGrant(json: string | null | undefined): MemberGrant | null {
  if (!json) return null
  try {
    return JSON.parse(json) as MemberGrant
  } catch {
    return null
  }
}

const rank = (r: SpaceRole): number => ROLE_RANK[r]
const identityOf = (r: { identity_id: string | null; box_public: string | null; sign_public: string | null }) =>
  r.identity_id && r.box_public && r.sign_public ? { id: r.identity_id, boxPublic: r.box_public, signPublic: r.sign_public } : null

const memberWire = (r: MemberRow, rotationDue: boolean): MemberWire => ({
  account: r.account_id,
  email: publicEmail(r.account_id, r.email),
  role: r.role,
  keyVersion: Number(r.key_version),
  identity: identityOf(r),
  grant: parseGrant(r.grant_json),
  rotationDue,
})

const linkWire = (l: LinkRow): LinkWire => ({
  id: l.id,
  object: l.object_id,
  size: Number(l.size),
  createdAt: isoReq(l.created_at),
  updatedAt: isoReq(l.updated_at),
  expiresAt: iso(l.expires_at),
})

function accountParam(v: unknown): string {
  if (typeof v !== 'string' || !ACCOUNT.test(v)) throw invalid('Ungültige Konto-ID')
  return v
}
function positiveInt(v: unknown, what: string): number {
  if (typeof v !== 'number' || !Number.isSafeInteger(v) || v < 1) throw invalid(`Ungültige ${what}`)
  return v
}

export function registerShareRoutes(app: FastifyInstance, rc: RouteContext): void {
  const { store, hub, now } = rc
  const auth = { preHandler: rc.requireAuth }

  async function signer(accountId: string): Promise<AccountRow> {
    const a = await store.getAccount(accountId)
    if (!a?.sign_public || !a.identity_id) throw conflict('Erst die Identität des Kontos hinterlegen')
    return a
  }

  /** Freigabe aus dem Rumpf lesen; sie muss von der Identität des angemeldeten Kontos für genau diesen Bereich signiert sein */
  async function readGrant(b: Body, spaceId: string, by: AccountRow): Promise<MemberGrant> {
    const g: MemberGrant = {
      account: accountParam(b.account),
      role: oneOf(b.role, ROLES, 'Rolle'),
      keyVersion: positiveInt(b.keyVersion, 'Schlüssel-Version'),
      sealedKey: rc.opaque(b, 'sealedKey'),
      grantedBy: str(b, 'grantedBy', 64),
      grantedBySign: str(b, 'grantedBySign', 64),
      sig: str(b, 'sig', 128),
    }
    if (g.grantedBySign !== by.sign_public || g.grantedBy !== by.identity_id) throw forbidden('Die Freigabe muss mit der eigenen Identität signiert sein')
    if (!(await verifyGrant(g, spaceId))) throw invalid('Signatur der Freigabe ist ungültig')
    return g
  }

  /** Org-/Team-Bereiche: wer darf dort Mitglied werden? */
  async function checkOrgTarget(space: Pick<SpaceRow, 'kind' | 'org_id'>, account: string): Promise<void> {
    if (!space.org_id) {
      if (account.startsWith(RECOVERY_PREFIX)) throw forbidden('Die Notfall-Identität gehört nur in Bereiche ihrer Organisation')
      return
    }
    if (account === recoveryAccount(space.org_id)) return
    if (account.startsWith(RECOVERY_PREFIX)) throw forbidden('Die Notfall-Identität gehört nur in Bereiche ihrer Organisation')
    if (await store.getOrgRole(space.org_id, account)) return
    if (space.kind === 'team') throw forbidden('In Teams sind nur Mitglieder der Organisation zulässig')
    const org = await store.getOrg(space.org_id)
    if (!policiesOf(org?.policies).allowExternalSharing) throw forbidden('Die Organisation erlaubt kein Teilen mit Personen außerhalb')
  }

  /** rc.membership liefert schon die wirksame Rolle (in Org-Bereichen durch die Org-Rolle gedeckelt, S-2) */
  async function requireManager(spaceId: string, accountId: string): Promise<MembershipRow> {
    const m = await rc.membership(spaceId, accountId)
    if (rank(m.role) < ROLE_RANK.admin) throw forbidden('Nur owner und admin verwalten Mitglieder und Schlüssel')
    return m
  }

  // ---------- Konten finden ----------
  app.get<{ Querystring: { email?: string } }>('/v1/accounts/lookup', auth, async (req) => {
    const c = rc.ctx(req)
    rc.rate(`lookup-ip:${rc.ip(req)}`, 30, LOOKUP_WINDOW_MS)
    rc.rate(`lookup-acct:${c.accountId}`, 30, LOOKUP_WINDOW_MS)
    const email = (typeof req.query.email === 'string' ? req.query.email : '').trim().toLowerCase()
    if (!EMAIL.test(email) || email.length > 254) throw invalid('Ungültige E-Mail-Adresse')
    const a = await store.findAccountByEmail(email)
    const identity = a ? identityOf(a) : null
    if (!a || !identity) throw notFound('Kein Konto mit dieser Adresse (oder noch ohne Schlüssel)')
    return { account: a.id, email: a.email, identity } satisfies AccountLookup
  })

  // ---------- Mitglieder ----------
  app.get<{ Params: { space: string } }>('/v1/spaces/:space/members', auth, async (req) => {
    const accountId = rc.ctx(req).accountId
    const m = await rc.membership(id(req.params.space, 'Bereichs-ID'), accountId)
    const due = Boolean(Number(m.rotation_due))
    const rows = await store.listMembers(m.id)
    // Gäste sehen keine Mitgliederliste mit E-Mail-Adressen – nur die Besitzer (Ansprechpartner) und sich selbst
    const visible = m.role === 'guest' ? rows.filter((r) => r.role === 'owner' || r.account_id === accountId) : rows
    return visible.map((r) => memberWire(r, due))
  })

  // Signaturschlüssel und Rollen ohne E-Mail-Adressen – auch für Gäste (Prüfen signierter Kommentare anderer Mitglieder)
  app.get<{ Params: { space: string } }>('/v1/spaces/:space/signers', auth, async (req) => {
    const m = await rc.membership(id(req.params.space, 'Bereichs-ID'), rc.ctx(req).accountId)
    const rows = await store.listMembers(m.id)
    // Nur, was zum Prüfen von Signaturen nötig ist: kein Schlüssel zum Verschlüsseln, keine Adresse
    return rows.map((r): SignerWire => {
      const i = identityOf(r)
      return { account: r.account_id, role: r.role, identity: i ? { id: i.id, signPublic: i.signPublic } : null }
    })
  })

  app.post<{ Params: { space: string } }>('/v1/spaces/:space/members', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const m = await requireManager(id(req.params.space, 'Bereichs-ID'), c.accountId)
    if (m.kind === 'private') throw forbidden('Private Bereiche lassen sich nicht teilen')
    const g = await readGrant(bodyOf(req), m.id, await signer(c.accountId))
    if (rank(g.role) > rank(m.role)) throw forbidden('Niemand vergibt eine Rolle über seiner eigenen')
    if (g.role === 'guest') {
      if (m.kind !== 'shared') throw forbidden('Gäste gibt es nur in einzeln geteilten Projekten, nicht in Organisations- oder Team-Bereichen')
      if ((await store.listObjects(m.id)).filter((o) => !Number(o.deleted)).length > 1) throw conflict('Ein Gast sieht genau ein Projekt – dieser Bereich enthält mehrere')
    }
    const target = await store.getAccount(g.account)
    if (!target || !identityOf(target)) throw notFound('Konto nicht gefunden oder noch ohne Schlüssel')
    const before = await store.listMembers(m.id)
    const existing = before.find((x) => x.account_id === g.account)
    if (existing && rank(await rc.effectiveRole(m, existing.role, existing.account_id)) > rank(m.role)) throw forbidden('Die Rolle eines höher gestellten Mitglieds lässt sich nicht ändern')
    await checkOrgTarget(m, g.account)
    if (!existing) await rc.limits?.check(c.accountId, 'shareMembers', m.id)
    const r = await store.grantMember({ spaceId: m.id, accountId: g.account, role: g.role, sealedKey: g.sealedKey, keyVersion: g.keyVersion, grantJson: JSON.stringify(g) })
    if (r === 'not_found') throw notFound('Bereich nicht gefunden')
    if (r === 'version') throw conflict('Die Schlüssel-Version ist nicht die aktuelle – bitte neu laden')
    if (r === 'last_owner') throw conflict('Der letzte owner kann seine Rolle nicht abgeben')
    const after = await store.listMembers(m.id)
    hub.push([...after.map((x) => x.account_id)], { type: 'spaces', reason: 'member' })
    const space = await store.getSpace(m.id)
    const row = after.find((x) => x.account_id === g.account)!
    return reply.status(r === 'created' ? 201 : 200).send(memberWire(row, Boolean(Number(space?.rotation_due))))
  })

  app.delete<{ Params: { space: string; account: string } }>('/v1/spaces/:space/members/:account', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const spaceId = id(req.params.space, 'Bereichs-ID')
    const target = accountParam(req.params.account)
    const m = await rc.membership(spaceId, c.accountId)
    const members = await store.listMembers(spaceId)
    const t = members.find((x) => x.account_id === target)
    if (!t) throw notFound('Kein Mitglied dieses Bereichs')
    // Verlassen darf jeder; andere entfernen nur owner/admin, und nur Gleich- oder Niedrigergestellte
    if (target !== c.accountId) {
      if (rank(m.role) < ROLE_RANK.admin) throw forbidden('Nur owner und admin entfernen Mitglieder')
      if (rank(await rc.effectiveRole(m, t.role, t.account_id)) > rank(m.role)) throw forbidden('Ein höher gestelltes Mitglied lässt sich nicht entfernen')
    }
    const r = await store.removeMember(spaceId, target)
    if (r === 'not_found') throw notFound('Kein Mitglied dieses Bereichs')
    if (r === 'last_owner') throw conflict('Der letzte owner kann den Bereich nicht verlassen – erst einen anderen owner bestimmen')
    hub.push(members.map((x) => x.account_id), { type: 'spaces', reason: 'member' })
    return reply.status(204).send()
  })

  // ---------- Schlüsselwechsel ----------
  app.post<{ Params: { space: string } }>('/v1/spaces/:space/rotate', auth, async (req) => {
    const c = rc.ctx(req)
    const m = await requireManager(id(req.params.space, 'Bereichs-ID'), c.accountId)
    const by = await signer(c.accountId)
    const b = bodyOf(req)
    const keyVersion = positiveInt(b.keyVersion, 'Schlüssel-Version')
    if (!Array.isArray(b.members) || b.members.length === 0) throw invalid('„members“ muss eine nicht-leere Liste sein')
    if (!Array.isArray(b.objects)) throw invalid('„objects“ muss eine Liste sein')
    const members: MemberGrant[] = []
    for (const raw of b.members) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Ungültige Freigabe')
      const g = await readGrant(raw as Body, m.id, by)
      if (g.keyVersion !== keyVersion) throw invalid('Alle Freigaben müssen die neue Schlüssel-Version tragen')
      members.push(g)
    }
    const objects = b.objects.map((raw: unknown) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('Ungültiger Objekt-Schlüssel')
      const o = raw as Body
      return { id: id(o.id, 'Objekt-ID'), wrappedKey: rc.opaque(o, 'wrappedKey') }
    })
    const r = await store.rotateSpace({
      spaceId: m.id,
      keyVersion,
      members: members.map((g) => ({ accountId: g.account, role: g.role, sealedKey: g.sealedKey, grantJson: JSON.stringify(g) })),
      objects,
    })
    if (r === 'version') throw conflict('Die neue Schlüssel-Version muss die bisherige + 1 sein')
    if (r === 'members') throw conflict('Die Freigaben passen nicht zu den aktuellen Mitgliedern (fehlt jemand oder stimmt eine Rolle nicht?)')
    if (r === 'objects') throw conflict('Jedes Objekt des Bereichs braucht genau einen neuen Inhalts-Schlüssel')
    hub.push(await store.memberAccounts(m.id), { type: 'spaces', reason: 'rotate' })
    return { keyVersion }
  })

  // ---------- Objekt-Schlüssel und Verschieben ----------
  app.get<{ Params: { id: string } }>('/v1/objects/:id/keys', auth, async (req) => {
    const { o } = await rc.objectFor(id(req.params.id, 'Objekt-ID'), rc.ctx(req).accountId)
    return (await store.getObjectKeys(o.id)).map((k) => ({ object: k.object_id, keyVersion: Number(k.key_version), wrappedKey: k.wrapped_key }) satisfies ObjectKeyWire)
  })

  app.post<{ Params: { id: string } }>('/v1/objects/:id/move', auth, async (req) => {
    const c = rc.ctx(req)
    const { o, m: from } = await rc.objectFor(id(req.params.id, 'Objekt-ID'), c.accountId)
    const b = bodyOf(req)
    const toId = id(b.space, 'Bereichs-ID')
    const wrappedKey = rc.opaque(b, 'wrappedKey')
    const keyVersion = positiveInt(b.keyVersion, 'Schlüssel-Version')
    if (toId === o.space_id) throw invalid('Das Objekt liegt schon in diesem Bereich')
    const to = await rc.membership(toId, c.accountId)
    if (rank(from.role) < ROLE_RANK.admin || rank(to.role) < ROLE_RANK.admin) throw forbidden('Verschieben dürfen nur owner und admin beider Bereiche')
    if (from.org_id && from.org_id !== to.org_id && !policiesOf((await store.getOrg(from.org_id))?.policies).allowExternalSharing)
      throw forbidden('Die Organisation erlaubt nicht, Projekte nach außen zu geben')
    if (await guestBlocksObject(store, to.id, o.id)) throw conflict('Im Zielbereich ist ein Gast – er darf nur das eine geteilte Projekt sehen')
    const before = await store.memberAccounts(from.id)
    // Aus dem privaten Bereich auf Wunsch des Clients: bisherige Einträge löschen (private Fassungen mit lokalen Pfaden);
    // der Client sendet danach den ganzen Stand neu. Ohne die Angabe (ältere Clients) bleibt das Log, wie es war.
    const purgeLog = b.purgeHistory === true && from.kind === 'private' ? { accountId: c.accountId } : undefined
    const r = await store.moveObject({ objectId: o.id, toSpace: to.id, wrappedKey, keyVersion, purgeLog })
    if (r === 'not_found') throw notFound('Objekt nicht gefunden')
    if (r === 'version') throw conflict('Die Schlüssel-Version des Zielbereichs ist nicht die aktuelle – bitte neu laden')
    if (r === 'history')
      throw conflict('Das Objekt hat Einträge unter älteren Schlüsseln (vor einem Schlüsselwechsel) und lässt sich deshalb nicht verschieben')
    hub.push([...before, ...(await store.memberAccounts(to.id))], { type: 'spaces', reason: 'move' })
    return objectWire((await store.getObject(o.id))!)
  })

  // ---------- Links ----------
  function expiry(v: unknown): number | null {
    if (v === null || v === undefined) return null
    const t = typeof v === 'string' ? Date.parse(v) : NaN
    if (!Number.isFinite(t)) throw invalid('„expiresAt“ muss ein Zeitpunkt (ISO) oder null sein')
    if (t <= now()) throw invalid('„expiresAt“ liegt in der Vergangenheit')
    return t
  }
  /** Links nur für Schreibberechtigte und nur, wenn eine Organisation sie erlaubt */
  async function checkLinkAllowed(m: MembershipRow): Promise<void> {
    // Gäste ausdrücklich: sie sollen genau ein Projekt sehen, nicht es nach außen weitergeben
    if (m.role === 'guest') throw forbidden('Gäste können keine Links anlegen')
    if (rank(m.role) < ROLE_RANK.editor) throw forbidden('Links dürfen nur Mitglieder mit Schreibrecht anlegen')
    if (m.org_id && !policiesOf((await store.getOrg(m.org_id))?.policies).allowLinks) throw forbidden('Die Organisation erlaubt keine Links nach außen')
  }
  const linkId = (v: unknown): string => {
    if (typeof v !== 'string' || !LINK_ID.test(v)) throw invalid('Ungültige Link-ID (16–64 Zeichen base64url)')
    return v
  }

  app.post('/v1/links', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const b = bodyOf(req)
    const lid = linkId(b.id)
    const { o, m } = await rc.objectFor(id(b.object, 'Objekt-ID'), c.accountId)
    await checkLinkAllowed(m)
    const body = rc.opaque(b, 'body')
    const expiresAt = expiry(b.expiresAt)
    rc.rate(`links-acct:${c.accountId}`, 120, 60 * 60_000)
    await rc.limits?.check(c.accountId, 'links', o.space_id)
    const t = now()
    const row: LinkRow = { id: lid, account_id: c.accountId, object_id: o.id, body, size: Buffer.byteLength(body, 'utf8'), created_at: t, updated_at: t, expires_at: expiresAt }
    if ((await store.createLink(row)) === 'conflict') throw conflict('Link-ID ist schon vergeben')
    return reply.status(201).send(linkWire(row))
  })

  app.put<{ Params: { id: string } }>('/v1/links/:id', auth, async (req) => {
    const c = rc.ctx(req)
    const l = await store.getLink(linkId(req.params.id))
    if (!l || l.account_id !== c.accountId) throw notFound('Link nicht gefunden')
    const { m } = await rc.objectFor(l.object_id, c.accountId)
    await checkLinkAllowed(m)
    // Abgelaufen: Inhalt ist (spätestens beim Aufräumen) weg – weder aktualisieren noch verlängern, neu anlegen
    if (l.expires_at !== null && Number(l.expires_at) <= now()) throw expired('Der Link ist abgelaufen – lege einen neuen an')
    const b = bodyOf(req)
    const expiresAt = 'expiresAt' in b ? expiry(b.expiresAt) : undefined
    if (!('body' in b)) {
      // nur den Ablauf ändern (verlängern, verkürzen, aufheben)
      if (expiresAt === undefined) throw invalid('„body“ oder „expiresAt“ fehlt')
      if (!(await store.setLinkExpiry(l.id, c.accountId, expiresAt))) throw notFound('Link nicht gefunden')
      return linkWire((await store.getLink(l.id))!)
    }
    const body = rc.opaque(b, 'body')
    if (!(await store.updateLink(l.id, c.accountId, body, Buffer.byteLength(body, 'utf8'), expiresAt, now()))) throw notFound('Link nicht gefunden')
    return linkWire((await store.getLink(l.id))!)
  })

  app.get('/v1/links', auth, async (req) => (await store.listLinks(rc.ctx(req).accountId)).map(linkWire))

  app.delete<{ Params: { id: string } }>('/v1/links/:id', auth, async (req, reply) => {
    if (!(await store.deleteLink(linkId(req.params.id), rc.ctx(req).accountId))) throw notFound('Link nicht gefunden')
    return reply.status(204).send()
  })

  // öffentlich: verschlossene Momentaufnahme – ohne Anmeldung, ratenbegrenzt
  app.get<{ Params: { id: string } }>('/v1/links/:id/body', async (req, reply) => {
    const addr = rc.ip(req)
    // wer schon oft unbekannte Link-IDs abgefragt hat, wird vor jedem Speicherzugriff abgewiesen (Durchprobieren)
    rc.strikes.check(`link-miss:${addr}`, LINK_MISS_MAX)
    rc.rate(`link-ip:${addr}`, 120, LINK_BODY_WINDOW_MS)
    reply.header('Cache-Control', 'no-store').header('Referrer-Policy', 'no-referrer').header('X-Robots-Tag', 'noindex')
    const gone = notFound('Link nicht gefunden oder gelöscht')
    const miss = (): HttpError => {
      rc.strikes.hit(`link-miss:${addr}`, LINK_MISS_MAX, LINK_MISS_WINDOW_MS)
      return gone
    }
    if (!LINK_ID.test(req.params.id)) throw miss()
    // ein einzelner Link über alle Adressen zusammen (verteiltes Abgreifen eines bekannten Links)
    rc.rate(`link-id:${req.params.id}`, LINK_ID_MAX, LINK_BODY_WINDOW_MS)
    const l = await store.publicLink(req.params.id)
    if (!l) throw miss()
    // abgelaufen (auch bevor das Aufräumen den Inhalt entfernt hat): 410, nie den Rumpf
    if (l.expires_at !== null && Number(l.expires_at) <= now()) throw expired()
    if (l.policies !== null && !policiesOf(l.policies).allowLinks) throw gone
    // nur solange der Ersteller noch Schreibrecht hat: wer zum Gast oder Leser herabgestuft wurde, dessen Links ruhen
    if (rank(await rc.effectiveRole({ org_id: l.org_id }, l.role, l.account_id)) < ROLE_RANK.editor) throw gone
    // Ablauf für den Hinweis in der Web-Ansicht (kein Geheimnis: der Server setzt ihn durch)
    return { body: l.body, expiresAt: iso(l.expires_at) }
  })

  // ---------- Web-Ansicht (statisch, entschlüsselt im Browser) ----------
  const files = new Map<string, Buffer>()
  async function webFile(name: string): Promise<Buffer | null> {
    const hit = files.get(name)
    if (hit) return hit
    try {
      const data = await readFile(join(rc.webDir, name))
      files.set(name, data)
      return data
    } catch {
      return null
    }
  }
  const strict = (reply: FastifyReply): FastifyReply =>
    reply
      .header('Content-Security-Policy', LINK_CSP)
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'DENY')
      .header('Cross-Origin-Opener-Policy', 'same-origin')
      .header('X-Robots-Tag', 'noindex')
  const serve = (name: string, type: string, cache: string) => async (_req: unknown, reply: FastifyReply) => {
    strict(reply)
    const data = await webFile(name)
    if (!data) return reply.status(404).type('text/plain; charset=utf-8').send('Web-Ansicht ist nicht gebaut (npm run build)')
    return reply.type(type).header('Cache-Control', cache).send(data)
  }
  app.get('/l/assets/link.js', serve('dist/link.js', 'text/javascript; charset=utf-8', 'public, max-age=300'))
  app.get('/l/assets/link.css', serve('link.css', 'text/css; charset=utf-8', 'public, max-age=300'))
  // Rahmen für Seiten mit Skripten: eigene, strengere CSP und einbettbar nur von der eigenen Web-Ansicht
  app.get('/l/assets/frame.html', async (_req, reply) => {
    const data = await webFile('frame.html')
    if (!data) return reply.status(404).type('text/plain; charset=utf-8').send('Web-Ansicht ist nicht gebaut')
    return reply
      .header('Content-Security-Policy', FRAME_CSP)
      .header('Referrer-Policy', 'no-referrer')
      .header('X-Content-Type-Options', 'nosniff')
      .header('X-Frame-Options', 'SAMEORIGIN')
      .header('X-Robots-Tag', 'noindex')
      .header('Cache-Control', 'public, max-age=300')
      .type('text/html; charset=utf-8')
      .send(data)
  })
  app.get<{ Params: { id: string } }>('/l/:id', async (req, reply) => {
    if (!ID.test(req.params.id)) {
      strict(reply)
      return reply.status(404).type('text/plain; charset=utf-8').send('Link nicht gefunden')
    }
    return serve('link.html', 'text/html; charset=utf-8', 'no-store')(req, reply)
  })
}
