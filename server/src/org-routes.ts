// Organisationen (Phase 4), Vertrag: packages/protocol/src/wire-share.ts. Eine Organisation hat einen eigenen Bereich
// (kind 'org') und beliebige Team-Bereiche (kind 'team', spaces.org_id). Schlüssel verteilen Admin-Geräte über
// POST /v1/spaces/:space/members; der Server führt nur Mitgliedschaften, Rollen, Einladungen und Richtlinien.
import { randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  ROLE_RANK,
  identityId,
  unb64,
  verifyGrant,
  verifyRecoveryClaim,
  verifyRecoveryEndorsement,
  type InviteWire,
  type MemberGrant,
  type OrgRecoveryWire,
  type RecoveryEndorsement,
  type RecoveryKeysWire,
  type OrgDetailWire,
  type OrgMemberWire,
  type OrgPolicies,
  parseArtifactConnectors,
  type OrgRole,
  type OrgWire,
  type TeamWire,
} from '@alraune/protocol'
import {
  DEFAULT_POLICIES,
  HARNESS_ID,
  EMAIL,
  bodyOf,
  conflict,
  forbidden,
  id,
  invalid,
  isoReq,
  key32,
  notFound,
  oneOf,
  policiesOf,
  publicEmail,
  spaceRoleFor,
  str,
  type RouteContext,
} from './http'
import type { InviteViewRow, OrgRow, TeamRow } from './store/types'

const ORG_ROLES: OrgRole[] = ['owner', 'admin', 'member']
const ORG_RANK: Record<OrgRole, number> = { member: 0, admin: 1, owner: 2 }
export const INVITE_TTL_MS = 7 * 24 * 60 * 60_000
export const INVITE_ADDR_MAX = 3
export const INVITE_ADDR_WINDOW_MS = 24 * 60 * 60_000
const ACCOUNT = /^[A-Za-z0-9_:-]{1,160}$/

const inviteWire = (i: InviteViewRow): InviteWire => ({
  id: i.id,
  org: i.org_id,
  orgMeta: i.org_meta,
  email: i.email,
  role: i.role,
  invitedBy: i.invited_by_email,
  createdAt: isoReq(i.created_at),
  expiresAt: isoReq(i.expires_at),
})
const teamWire = (t: TeamRow): TeamWire => ({ space: t.id, meta: t.meta, memberCount: Number(t.member_count) })

export function registerOrgRoutes(app: FastifyInstance, rc: RouteContext): void {
  const { store, hub, now } = rc
  const auth = { preHandler: rc.requireAuth }

  const orgWire = async (o: OrgRow, role: OrgRole): Promise<OrgWire> => ({
    id: o.id,
    meta: o.meta,
    role,
    space: o.space_id,
    createdAt: isoReq(o.created_at),
    tier: (await rc.limits?.orgTier?.(o.id)) ?? 'enterprise',
    policies: policiesOf(o.policies),
  })

  /** Organisation samt eigener Rolle; Nicht-Mitglieder erfahren nicht, ob es sie gibt */
  async function orgOf(orgId: string, accountId: string): Promise<{ org: OrgRow; role: OrgRole }> {
    const [org, role] = await Promise.all([store.getOrg(orgId), store.getOrgRole(orgId, accountId)])
    if (!org || !role) throw notFound('Organisation nicht gefunden')
    return { org, role }
  }
  function requireAdmin(role: OrgRole): void {
    if (ORG_RANK[role] < ORG_RANK.admin) throw forbidden('Nur owner und admin verwalten die Organisation')
  }
  async function orgAccounts(orgId: string): Promise<string[]> {
    return (await store.listOrgMembers(orgId)).map((m) => m.account_id)
  }
  /** Notfall-Identität samt Signatur des Besitzers, wie gespeichert (geprüft wird in der App) */
  async function recoveryWire(org: OrgRow): Promise<OrgRecoveryWire | null> {
    if (!org.recovery_account) return null
    const a = await store.getAccount(org.recovery_account)
    if (!a?.identity_id || !a.box_public || !a.sign_public) return null
    let endorsement: RecoveryEndorsement | null = null
    try {
      endorsement = org.recovery_endorsement ? (JSON.parse(org.recovery_endorsement) as RecoveryEndorsement) : null
    } catch {
      endorsement = null
    }
    return { identity: { id: a.identity_id, boxPublic: a.box_public, signPublic: a.sign_public }, endorsement }
  }
  const accountParam = (v: string): string => {
    if (!ACCOUNT.test(v)) throw invalid('Ungültige Konto-ID')
    return v
  }

  // ---------- Organisationen ----------
  app.post('/v1/orgs', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const b = bodyOf(req)
    const orgId = id(b.id, 'Organisations-ID')
    const meta = rc.opaque(b, 'meta')
    const sp = b.space
    if (!sp || typeof sp !== 'object' || Array.isArray(sp)) throw invalid('„space“ fehlt')
    const spaceId = id((sp as Record<string, unknown>).id, 'Bereichs-ID')
    const sealedKey = rc.opaque(sp as Record<string, unknown>, 'sealedKey')
    rc.rate(`org-create:${c.accountId}`, 20, 60 * 60_000)
    await rc.limits?.check(c.accountId, 'orgs', orgId)
    const r = await store.createOrg({ id: orgId, meta, spaceId, sealedKey, accountId: c.accountId, policies: JSON.stringify(DEFAULT_POLICIES), now: now() })
    if (r === 'exists') throw conflict('Organisations- oder Bereichs-ID ist schon vergeben')
    hub.push([c.accountId], { type: 'orgs' })
    return reply.status(201).send(await orgWire((await store.getOrg(orgId))!, 'owner'))
  })

  app.get('/v1/orgs', auth, async (req) => Promise.all((await store.listOrgs(rc.ctx(req).accountId)).map((o) => orgWire(o, o.role))))

  app.get<{ Params: { org: string } }>('/v1/orgs/:org', auth, async (req) => {
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), rc.ctx(req).accountId)
    const [members, teams, invites] = await Promise.all([
      store.listOrgMembers(org.id),
      store.listTeams(org.id),
      ORG_RANK[role] >= ORG_RANK.admin ? store.listOrgInvites(org.id, now()) : Promise.resolve([]),
    ])
    const memberWires: OrgMemberWire[] = members.map((m) => ({
      account: m.account_id,
      email: publicEmail(m.account_id, m.email),
      role: m.role,
      identity: m.identity_id && m.box_public && m.sign_public ? { id: m.identity_id, boxPublic: m.box_public, signPublic: m.sign_public } : null,
      awaitingKeys: !Number(m.in_space),
    }))
    return {
      ...(await orgWire(org, role)),
      members: memberWires,
      teams: teams.map(teamWire),
      invites: invites.map(inviteWire),
      policies: policiesOf(org.policies),
      hasRecovery: Boolean(org.recovery_account),
      recovery: await recoveryWire(org),
      seats: { used: members.length, limit: (await rc.limits?.seats?.(org.id)) ?? null },
    } satisfies OrgDetailWire
  })

  app.patch<{ Params: { org: string } }>('/v1/orgs/:org', auth, async (req) => {
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), rc.ctx(req).accountId)
    requireAdmin(role)
    const b = bodyOf(req)
    const patch: { meta?: string; policies?: string } = {}
    if (b.meta !== undefined) patch.meta = rc.opaque(b, 'meta')
    if (b.policies !== undefined) {
      if (!b.policies || typeof b.policies !== 'object' || Array.isArray(b.policies)) throw invalid('„policies“ muss ein Objekt sein')
      const p = b.policies as Record<string, unknown>
      const next: OrgPolicies = policiesOf(org.policies)
      for (const k of ['requireSafetyCode', 'allowLinks', 'allowExternalSharing'] as const) {
        if (p[k] === undefined) continue
        if (typeof p[k] !== 'boolean') throw invalid(`Richtlinie „${k}“ muss wahr oder falsch sein`)
        next[k] = p[k]
      }
      if (p.allowedHarnesses !== undefined) {
        const list = p.allowedHarnesses
        if (list === null) next.allowedHarnesses = null
        else if (!Array.isArray(list) || list.length === 0 || list.length > 32 || !list.every((x) => typeof x === 'string' && HARNESS_ID.test(x)))
          throw invalid('„allowedHarnesses“ muss null (alle) oder eine nicht-leere Liste von Harness-Kennungen sein')
        else next.allowedHarnesses = [...new Set(list as string[])]
      }
      if (p.artifactConnectors !== undefined) {
        const ac = parseArtifactConnectors(p.artifactConnectors)
        if (!ac) throw invalid('„artifactConnectors“ braucht mode off, read, on oder auto und hosts null oder eine Liste von 1–50 Hosts')
        next.artifactConnectors = ac
      }
      patch.policies = JSON.stringify(next)
    }
    await store.updateOrg(org.id, patch)
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    return orgWire((await store.getOrg(org.id))!, role)
  })

  // ---------- Einladungen ----------
  app.post<{ Params: { org: string } }>('/v1/orgs/:org/invites', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    requireAdmin(role)
    const b = bodyOf(req)
    const email = str(b, 'email', 254).trim().toLowerCase()
    if (!EMAIL.test(email)) throw invalid('Ungültige E-Mail-Adresse')
    const inviteRole = oneOf(b.role, ORG_ROLES, 'Rolle')
    if (ORG_RANK[inviteRole] > ORG_RANK[role]) throw forbidden('Niemand vergibt eine Rolle über seiner eigenen')
    rc.rate(`invite-acct:${c.accountId}`, 50, 60 * 60_000)
    const existing = await store.findAccountByEmail(email)
    if (existing && (await store.getOrgRole(org.id, existing.id))) throw conflict('Diese Person ist schon Mitglied der Organisation')
    if ((await store.listOrgInvites(org.id, now())).some((i) => i.email === email)) throw conflict('Für diese Adresse gibt es schon eine offene Einladung')
    // je Organisation und Zieladresse (erst nach den Prüfungen gezählt): keine Mail-Flut, und keine fremde Organisation
    // kann das Kontingent einer Adresse für alle anderen aufbrauchen
    rc.rate(`invite-addr:${org.id}:${email}`, INVITE_ADDR_MAX, INVITE_ADDR_WINDOW_MS)
    await rc.limits?.check(c.accountId, 'seats', org.id)
    const t = now()
    const inviteId = randomBytes(16).toString('base64url')
    await store.createInvite({ id: inviteId, org_id: org.id, email, role: inviteRole, invited_by: c.accountId, created_at: t, expires_at: t + INVITE_TTL_MS })
    const inviter = await store.getAccount(c.accountId)
    try {
      await rc.mailer.sendInvite(email, inviter?.email ?? '')
    } catch (e) {
      await store.deleteInvite(inviteId)
      req.log.error({ err: { message: (e as Error).message } }, 'Einladung konnte nicht verschickt werden')
      return reply.status(503).send({ error: 'Einladung konnte nicht verschickt werden' })
    }
    hub.push([...(existing ? [existing.id] : []), ...(await orgAccounts(org.id))], { type: 'orgs' })
    const view = (await store.listOrgInvites(org.id, now())).find((i) => i.id === inviteId)!
    return reply.status(201).send(inviteWire(view))
  })

  app.delete<{ Params: { org: string; id: string } }>('/v1/orgs/:org/invites/:id', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const orgId = id(req.params.org, 'Organisations-ID')
    const inv = await store.getInvite(id(req.params.id, 'Einladungs-ID'))
    const me = await store.getAccount(c.accountId)
    const role = await store.getOrgRole(orgId, c.accountId)
    // zurückziehen (admin+) oder ablehnen (die eingeladene Person selbst)
    const allowed = inv && inv.org_id === orgId && ((role && ORG_RANK[role] >= ORG_RANK.admin) || inv.email === me?.email)
    if (!inv || !allowed) throw notFound('Einladung nicht gefunden')
    await store.deleteInvite(inv.id)
    hub.push(await orgAccounts(orgId), { type: 'orgs' })
    return reply.status(204).send()
  })

  app.get('/v1/invites', auth, async (req) => {
    const me = await store.getAccount(rc.ctx(req).accountId)
    if (!me) return []
    return (await store.listInvitesForEmail(me.email, now())).map(inviteWire)
  })

  app.post<{ Params: { id: string } }>('/v1/invites/:id/accept', auth, async (req) => {
    const c = rc.ctx(req)
    const me = await store.getAccount(c.accountId)
    const inv = await store.getInvite(id(req.params.id, 'Einladungs-ID'))
    if (!me || !inv || inv.email !== me.email || Number(inv.expires_at) <= now()) throw notFound('Einladung nicht gefunden oder abgelaufen')
    if (!me.identity_id) throw conflict('Erst die Identität des Kontos hinterlegen')
    if (!(await store.getOrgRole(inv.org_id, c.accountId))) await rc.limits?.check(c.accountId, 'seats', inv.org_id)
    if (!(await store.acceptInvite(inv.id, c.accountId, now()))) throw notFound('Einladung nicht gefunden oder abgelaufen')
    // Admin-Geräte geben dem neuen Mitglied danach die Bereichs-Schlüssel (awaitingKeys)
    hub.push(await orgAccounts(inv.org_id), { type: 'orgs' })
    const { org, role } = await orgOf(inv.org_id, c.accountId)
    return orgWire(org, role)
  })

  // ---------- Mitglieder ----------
  app.patch<{ Params: { org: string; account: string } }>('/v1/orgs/:org/members/:account', auth, async (req) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    requireAdmin(role)
    const target = accountParam(req.params.account)
    const next = oneOf(bodyOf(req).role, ORG_ROLES, 'Rolle')
    const current = await store.getOrgRole(org.id, target)
    if (!current) throw notFound('Kein Mitglied der Organisation')
    if (ORG_RANK[current] > ORG_RANK[role] || ORG_RANK[next] > ORG_RANK[role]) throw forbidden('owner kann nur ein owner vergeben oder ändern')
    const r = await store.setOrgMemberRole(org.id, target, next)
    if (r === 'not_found') throw notFound('Kein Mitglied der Organisation')
    if (r === 'last_owner') throw conflict('Der letzte owner kann seine Rolle nicht abgeben')
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    return { account: target, role: next }
  })

  app.delete<{ Params: { org: string; account: string } }>('/v1/orgs/:org/members/:account', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    const target = accountParam(req.params.account)
    const current = await store.getOrgRole(org.id, target)
    if (!current) throw notFound('Kein Mitglied der Organisation')
    if (target !== c.accountId) {
      requireAdmin(role)
      if (ORG_RANK[current] > ORG_RANK[role]) throw forbidden('Ein owner lässt sich nur von einem owner entfernen')
    }
    const before = await orgAccounts(org.id)
    const r = await store.removeOrgMember(org.id, target)
    if (r === 'not_found') throw notFound('Kein Mitglied der Organisation')
    if (r === 'last_owner') throw conflict('Der letzte owner kann die Organisation nicht verlassen – erst einen anderen owner bestimmen')
    // betroffene Bereiche stehen jetzt auf rotationDue; ein Admin-Gerät wechselt die Schlüssel
    const affected = new Set<string>([target])
    for (const s of r) for (const a of await store.memberAccounts(s)) affected.add(a)
    hub.push(affected, { type: 'spaces', reason: 'member' })
    hub.push(before, { type: 'orgs' })
    return reply.status(204).send()
  })

  // ---------- Teams ----------
  app.post<{ Params: { org: string } }>('/v1/orgs/:org/teams', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    requireAdmin(role)
    const sp = bodyOf(req).space
    if (!sp || typeof sp !== 'object' || Array.isArray(sp)) throw invalid('„space“ fehlt')
    const s = sp as Record<string, unknown>
    const spaceId = id(s.id, 'Bereichs-ID')
    const r = await store.createTeam({ orgId: org.id, spaceId, sealedKey: rc.opaque(s, 'sealedKey'), meta: rc.opaque(s, 'meta'), accountId: c.accountId, now: now() })
    if (r === 'exists') throw conflict('Bereichs-ID ist schon vergeben')
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    const team = (await store.listTeams(org.id)).find((t) => t.id === spaceId)!
    return reply.status(201).send(teamWire(team))
  })

  app.delete<{ Params: { org: string; space: string } }>('/v1/orgs/:org/teams/:space', auth, async (req, reply) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    requireAdmin(role)
    const spaceId = id(req.params.space, 'Bereichs-ID')
    const members = await store.memberAccounts(spaceId)
    const r = await store.deleteTeam(org.id, spaceId)
    if (r === 'not_found') throw notFound('Team nicht gefunden')
    if (r === 'not_empty') throw conflict('Das Team enthält noch Projekte – erst verschieben')
    hub.push(members, { type: 'spaces', reason: 'member' })
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    return reply.status(204).send()
  })

  // ---------- Notfall-Zugang ----------
  app.put<{ Params: { org: string } }>('/v1/orgs/:org/recovery', auth, async (req) => {
    const c = rc.ctx(req)
    const { org, role } = await orgOf(id(req.params.org, 'Organisations-ID'), c.accountId)
    if (role !== 'owner') throw forbidden('Den Notfall-Zugang richtet nur ein owner ein')
    const raw = bodyOf(req).identity
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw invalid('„identity“ fehlt')
    const i = raw as Record<string, unknown>
    const identity = { id: str(i, 'id', 64), boxPublic: str(i, 'boxPublic', 64), signPublic: str(i, 'signPublic', 64) }
    key32(identity.boxPublic, 'boxPublic')
    key32(identity.signPublic, 'signPublic')
    if ((await identityId(unb64(identity.signPublic))) !== identity.id) throw invalid('Identitäts-ID passt nicht zum Signatur-Schlüssel')
    // Signatur des Besitzers über die Notfall-Identität: von der eigenen Identität, gültig für genau diese Organisation
    const e = bodyOf(req).endorsement
    if (!e || typeof e !== 'object' || Array.isArray(e)) throw invalid('„endorsement“ fehlt – die Notfall-Identität muss vom Besitzer signiert sein')
    const er = e as Record<string, unknown>
    const endorsement: RecoveryEndorsement = { by: str(er, 'by', 64), bySign: str(er, 'bySign', 64), sig: str(er, 'sig', 128) }
    const me = await store.getAccount(c.accountId)
    if (!me?.sign_public || endorsement.bySign !== me.sign_public || endorsement.by !== me.identity_id) throw forbidden('Die Notfall-Identität muss mit der eigenen Identität signiert sein')
    if (!(await verifyRecoveryEndorsement(endorsement, org.id, identity))) throw invalid('Signatur über die Notfall-Identität ist ungültig')
    const r = await store.setRecovery(org.id, identity, JSON.stringify(endorsement), now())
    const affected = new Set<string>()
    for (const s of r.removedFrom) for (const a of await store.memberAccounts(s)) affected.add(a)
    if (affected.size) hub.push(affected, { type: 'spaces', reason: 'member' })
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    return { account: r.accountId, identity }
  })

  /**
   * Nachweis, dass die anfragende Person die Notfall-Wörter hat (Signatur der Notfall-Identität über Organisation,
   * eigenes Konto und Zeitpunkt). Nur für owner/admin der Organisation; höchstens 5 Minuten alt.
   */
  async function recoveryProof(req: FastifyRequest, orgId: string, accountId: string): Promise<{ org: OrgRow; role: OrgRole; recovery: string }> {
    const { org, role } = await orgOf(orgId, accountId)
    requireAdmin(role)
    rc.rate(`org-recovery:${accountId}`, 20, 60 * 60_000)
    if (!org.recovery_account) throw notFound('Für diese Organisation ist kein Notfall-Zugang eingerichtet')
    const rec = await store.getAccount(org.recovery_account)
    if (!rec?.sign_public) throw notFound('Für diese Organisation ist kein Notfall-Zugang eingerichtet')
    const b = bodyOf(req)
    const at = b.at
    const sig = str(b, 'sig', 128)
    if (typeof at !== 'number' || !Number.isSafeInteger(at) || Math.abs(now() - at) > RECOVERY_PROOF_MS) throw invalid('Der Nachweis ist abgelaufen – bitte erneut versuchen')
    if (!(await verifyRecoveryClaim(rec.sign_public, org.id, accountId, at, sig))) throw forbidden('Der Nachweis passt nicht zum Notfall-Zugang dieser Organisation')
    return { org, role, recovery: org.recovery_account }
  }

  /** Bereiche der Organisation (eigener und Teams) */
  async function orgSpaces(org: OrgRow): Promise<string[]> {
    return [org.space_id, ...(await store.listTeams(org.id)).map((t) => t.id)]
  }

  // Freigaben an die Notfall-Identität abholen (sie sind an deren Schlüssel versiegelt; öffnen kann nur, wer die Wörter hat)
  app.post<{ Params: { org: string } }>('/v1/orgs/:org/recovery/keys', auth, async (req) => {
    const c = rc.ctx(req)
    const { org, recovery } = await recoveryProof(req, id(req.params.org, 'Organisations-ID'), c.accountId)
    const spaces: RecoveryKeysWire['spaces'] = []
    for (const s of await orgSpaces(org)) {
      const sp = await store.getSpace(s)
      if (!sp) continue
      const m = (await store.listMembers(s)).find((x) => x.account_id === recovery)
      let grant: MemberGrant | null = null
      try {
        grant = m?.grant_json ? (JSON.parse(m.grant_json) as MemberGrant) : null
      } catch {
        grant = null
      }
      spaces.push({ space: s, keyVersion: Number(sp.key_version), grant: grant && Number(m!.key_version) === Number(sp.key_version) ? grant : null })
    }
    return { spaces } satisfies RecoveryKeysWire
  })

  // Sich selbst mit eigenen, signierten Freigaben wieder in die Bereiche eintragen (nach dem Öffnen der Notfall-Freigaben)
  app.post<{ Params: { org: string } }>('/v1/orgs/:org/recovery/claim', auth, async (req) => {
    const c = rc.ctx(req)
    const { org, role } = await recoveryProof(req, id(req.params.org, 'Organisations-ID'), c.accountId)
    const me = await store.getAccount(c.accountId)
    if (!me?.sign_public || !me.identity_id || !me.box_public) throw conflict('Erst die Identität des Kontos hinterlegen')
    const raw = bodyOf(req).grants
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 200) throw invalid('„grants“ fehlt')
    const allowed = new Set(await orgSpaces(org))
    const cap = spaceRoleFor(role)
    const checked: { space: string; g: MemberGrant }[] = []
    for (const x of raw) {
      if (!x || typeof x !== 'object' || Array.isArray(x)) throw invalid('Ungültige Freigabe')
      const r = x as Record<string, unknown>
      const space = id(r.space, 'Bereichs-ID')
      if (!allowed.has(space)) throw forbidden('Nur Bereiche dieser Organisation')
      const g = r.grant as MemberGrant
      if (!g || typeof g !== 'object') throw invalid('Ungültige Freigabe')
      if (g.account !== c.accountId) throw forbidden('Eintragen lässt sich nur das eigene Konto')
      if (g.grantedBy !== me.identity_id || g.grantedBySign !== me.sign_public) throw forbidden('Die Freigabe muss mit der eigenen Identität signiert sein')
      if (!(await verifyGrant(g, space))) throw invalid('Signatur der Freigabe ist ungültig')
      if (g.role === 'guest' || ROLE_RANK[g.role] > ROLE_RANK[cap]) throw forbidden('Rolle über der eigenen Rolle in der Organisation')
      rc.opaque(g as unknown as Record<string, unknown>, 'sealedKey')
      // schon Mitglied mit mindestens dieser Rolle und dem aktuellen Schlüssel (z. B. owner eines selbst angelegten Teams):
      // nichts schreiben – sonst würde die Rolle gesenkt oder der letzte owner abgelehnt
      const cur = await store.getMembership(space, c.accountId)
      if (cur && ROLE_RANK[cur.role] >= ROLE_RANK[g.role] && cur.member_key_version === cur.key_version) continue
      if (cur && ROLE_RANK[cur.role] > ROLE_RANK[g.role]) throw conflict('Die Freigabe würde die eigene Rolle in einem Bereich senken')
      checked.push({ space, g })
    }
    const done: string[] = []
    for (const { space, g } of checked) {
      const r = await store.grantMember({ spaceId: space, accountId: c.accountId, role: g.role, sealedKey: g.sealedKey, keyVersion: g.keyVersion, grantJson: JSON.stringify(g) })
      if (r === 'not_found') throw notFound('Bereich nicht gefunden')
      if (r === 'version') throw conflict('Die Schlüssel-Version ist nicht die aktuelle – bitte neu laden')
      if (r === 'last_owner') throw conflict('Der letzte owner kann seine Rolle nicht abgeben')
      done.push(space)
      hub.push(await store.memberAccounts(space), { type: 'spaces', reason: 'member' })
    }
    hub.push(await orgAccounts(org.id), { type: 'orgs' })
    return { spaces: done }
  })
}

/** Wie lange ein Nachweis mit den Notfall-Wörtern gilt (Uhren von Gerät und Server dürfen etwas abweichen) */
const RECOVERY_PROOF_MS = 5 * 60_000
