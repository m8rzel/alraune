// Organizations (phase 4): invitations, members, teams, policies, emergency access – SQLite and Postgres.
import { randomBytes } from 'node:crypto'
import { deriveIdentity, endorseRecovery, linkKey, newKey, openForPerson, publicIdentity, sealForPerson, sealLink, signGrant, signRecoveryClaim, unb64 } from '@alraune/protocol'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { harness, PG_URL, type Harness } from './helpers'
import { grantFor, person, requester, rid, sharedSpace, target, type Person } from './share-helpers'

function suite(kind: 'sqlite' | 'postgres'): void {
  let h: Harness
  beforeEach(async () => {
    h = await harness(kind)
  })
  afterEach(async () => {
    await h.close()
  })
  const req = requester(() => h)

  /** anna founds an organization */
  async function org(anna: Person) {
    const orgId = rid()
    const space = rid()
    const key = await newKey()
    const r = await req(anna.s, 'POST', '/v1/orgs', { id: orgId, meta: 'a1.firma', space: { id: space, sealedKey: await sealForPerson(unb64(anna.pub.boxPublic), key) } })
    expect(r.statusCode).toBe(201)
    return { orgId, space, key, wire: r.json() }
  }
  /** invites and accepts */
  async function join(by: Person, orgId: string, who: Person, role: 'owner' | 'admin' | 'member' = 'member') {
    const inv = await req(by.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: who.s.email, role })
    expect(inv.statusCode).toBe(201)
    const acc = await req(who.s, 'POST', `/v1/invites/${inv.json().id}/accept`)
    expect(acc.statusCode).toBe(200)
    return acc.json()
  }
  async function grant(by: Person, space: string, to: Person, role: 'owner' | 'admin' | 'editor' | 'viewer', key: Uint8Array, keyVersion = 1) {
    return req(by.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(by.id, space, target(to), role, keyVersion, key))
  }

  it('founds an organization with its own space', async () => {
    const anna = await person(h, 'anna@example.org')
    const { orgId, space, wire } = await org(anna)
    expect(wire).toMatchObject({ id: orgId, meta: 'a1.firma', role: 'owner', space, tier: 'enterprise' })
    expect((await req(anna.s, 'GET', '/v1/orgs')).json()).toEqual([wire])
    const d = (await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json()
    expect(d).toMatchObject({
      members: [{ account: anna.s.accountId, email: 'anna@example.org', role: 'owner', identity: anna.pub, awaitingKeys: false }],
      teams: [],
      invites: [],
      policies: { requireSafetyCode: true, allowLinks: true, allowExternalSharing: false },
      hasRecovery: false,
      seats: { used: 1, limit: null },
    })
    expect((await req(anna.s, 'GET', '/v1/spaces')).json()).toEqual([expect.objectContaining({ id: space, kind: 'org', role: 'owner', org: orgId, meta: 'a1.firma' })])
    // taken IDs; strangers see nothing
    expect((await req(anna.s, 'POST', '/v1/orgs', { id: orgId, meta: 'a1.x', space: { id: rid(), sealedKey: 'a1.k' } })).statusCode).toBe(409)
    expect((await req(anna.s, 'POST', '/v1/orgs', { id: rid(), meta: 'a1.x', space: { id: space, sealedKey: 'a1.k' } })).statusCode).toBe(409)
    const eve = await person(h, 'eve@example.org')
    expect((await req(eve.s, 'GET', `/v1/orgs/${orgId}`)).statusCode).toBe(404)
    expect((await req(eve.s, 'GET', '/v1/orgs')).json()).toEqual([])
  })

  it('invites by mail; once accepted, the member waits for keys', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId, space, key } = await org(anna)
    const inv = await req(anna.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'BEN@example.org', role: 'member' })
    expect(inv.statusCode).toBe(201)
    expect(inv.json()).toMatchObject({ org: orgId, orgMeta: 'a1.firma', email: 'ben@example.org', role: 'member', invitedBy: 'anna@example.org' })
    expect(h.mailer.invites).toEqual([{ email: 'ben@example.org', invitedBy: 'anna@example.org' }])
    expect((await req(anna.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'ben@example.org', role: 'member' })).statusCode).toBe(409)
    expect((await req(ben.s, 'GET', '/v1/invites')).json()).toEqual([inv.json()])
    expect((await req(anna.s, 'GET', '/v1/invites')).json()).toEqual([])
    // someone else's invitation cannot be accepted
    expect((await req(anna.s, 'POST', `/v1/invites/${inv.json().id}/accept`)).statusCode).toBe(404)
    const acc = await req(ben.s, 'POST', `/v1/invites/${inv.json().id}/accept`)
    expect(acc.statusCode).toBe(200)
    expect(acc.json()).toMatchObject({ id: orgId, role: 'member', space })
    expect((await req(ben.s, 'GET', '/v1/invites')).json()).toEqual([])
    let d = (await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json()
    expect(d.members.find((m: { account: string }) => m.account === ben.s.accountId)).toMatchObject({ role: 'member', awaitingKeys: true })
    expect(d.invites).toEqual([]) // only admins see invitations
    expect(d.seats.used).toBe(2)
    // admin device gives the key
    expect((await grant(anna, space, ben, 'editor', key)).statusCode).toBe(201)
    d = (await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json()
    expect(d.members.find((m: { account: string }) => m.account === ben.s.accountId).awaitingKeys).toBe(false)
    // already a member → no new invitation
    expect((await req(anna.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'ben@example.org', role: 'member' })).statusCode).toBe(409)
    // member does not invite
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'cara@example.org', role: 'member' })).statusCode).toBe(403)
  })

  it('invitations: roles, declining, withdrawing, expiry', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cara = await person(h, 'cara@example.org')
    const { orgId } = await org(anna)
    await join(anna, orgId, ben, 'admin')
    // admin does not grant owner
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'cara@example.org', role: 'owner' })).statusCode).toBe(403)
    const i1 = (await req(ben.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'cara@example.org', role: 'member' })).json()
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().invites).toEqual([i1])
    // the invitee declines
    expect((await req(cara.s, 'DELETE', `/v1/orgs/${orgId}/invites/${i1.id}`)).statusCode).toBe(204)
    expect((await req(cara.s, 'POST', `/v1/invites/${i1.id}/accept`)).statusCode).toBe(404)
    // admin withdraws
    const i2 = (await req(ben.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'cara@example.org', role: 'member' })).json()
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/invites/${i2.id}`)).statusCode).toBe(204)
    expect((await req(cara.s, 'GET', '/v1/invites')).json()).toEqual([])
    // expiry after 7 days (fetch a new session beforehand)
    const i3 = (await req(ben.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: 'cara@example.org', role: 'member' })).json()
    h.clock.t += 7 * 24 * 60 * 60_000 + 1
    const { login } = await import('./helpers')
    const c2 = await login(h, 'cara@example.org')
    expect((await req(c2, 'GET', '/v1/invites')).json()).toEqual([])
    expect((await req(c2, 'POST', `/v1/invites/${i3.id}/accept`)).statusCode).toBe(404)
  })

  it('invitations are limited per organization and target address (3 in 24 h)', async () => {
    await h.close()
    h = await harness(kind, { RATE_LIMITS: 'true' })
    const anna = await person(h, 'anna@example.org')
    const o1 = await org(anna)
    const o2 = await org(anna)
    for (let i = 0; i < 3; i++) {
      const inv = await req(anna.s, 'POST', `/v1/orgs/${o1.orgId}/invites`, { email: 'eve@example.org', role: 'member' })
      expect(inv.statusCode).toBe(201)
      expect((await req(anna.s, 'DELETE', `/v1/orgs/${o1.orgId}/invites/${inv.json().id}`)).statusCode).toBe(204)
    }
    expect((await req(anna.s, 'POST', `/v1/orgs/${o1.orgId}/invites`, { email: 'eve@example.org', role: 'member' })).statusCode).toBe(429)
    expect((await req(anna.s, 'POST', `/v1/orgs/${o1.orgId}/invites`, { email: 'EVE@example.org', role: 'member' })).statusCode).toBe(429)
    expect(h.mailer.invites).toHaveLength(3)
    // another organization cannot use up the quota for everyone
    const o2inv = await req(anna.s, 'POST', `/v1/orgs/${o2.orgId}/invites`, { email: 'eve@example.org', role: 'member' })
    expect(o2inv.statusCode).toBe(201)
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${o2.orgId}/invites/${o2inv.json().id}`)).statusCode).toBe(204)
    // other addresses stay free; after 24 h it works again
    expect((await req(anna.s, 'POST', `/v1/orgs/${o1.orgId}/invites`, { email: 'finn@example.org', role: 'member' })).statusCode).toBe(201)
    h.clock.t += 24 * 60 * 60_000 + 1
    const { login } = await import('./helpers')
    const a2 = await login(h, 'anna@example.org')
    expect((await req(a2, 'POST', `/v1/orgs/${o1.orgId}/invites`, { email: 'eve@example.org', role: 'member' })).statusCode).toBe(201)
  })

  it('roles in the organization: owner only by owner, the last owner stays', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cara = await person(h, 'cara@example.org')
    const { orgId } = await org(anna)
    await join(anna, orgId, ben, 'admin')
    await join(anna, orgId, cara, 'member')
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}/members/${cara.s.accountId}`, { role: 'owner' })).statusCode).toBe(403)
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}/members/${anna.s.accountId}`, { role: 'member' })).statusCode).toBe(403)
    expect((await req(cara.s, 'PATCH', `/v1/orgs/${orgId}/members/${cara.s.accountId}`, { role: 'admin' })).statusCode).toBe(403)
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}/members/${cara.s.accountId}`, { role: 'admin' })).statusCode).toBe(200)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}/members/${anna.s.accountId}`, { role: 'admin' })).statusCode).toBe(409)
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/members/${anna.s.accountId}`)).statusCode).toBe(409)
    expect((await req(ben.s, 'DELETE', `/v1/orgs/${orgId}/members/${anna.s.accountId}`)).statusCode).toBe(403)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}/members/${ben.s.accountId}`, { role: 'owner' })).statusCode).toBe(200)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}/members/${anna.s.accountId}`, { role: 'member' })).statusCode).toBe(200)
    // policies and name only admin+
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { meta: 'a1.neu' })).statusCode).toBe(403)
    const p = await req(ben.s, 'PATCH', `/v1/orgs/${orgId}`, { meta: 'a1.neu', policies: { allowLinks: false } })
    expect(p.statusCode).toBe(200)
    expect(p.json().meta).toBe('a1.neu')
    expect((await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json().policies).toEqual({ requireSafetyCode: true, allowLinks: false, allowExternalSharing: false, allowedHarnesses: null, artifactConnectors: { mode: 'read', hosts: null } })
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowLinks: 'ja' } })).statusCode).toBe(400)
  })

  it('teams only with org members; empty teams can be deleted', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const eve = await person(h, 'eve@example.org')
    const { orgId } = await org(anna)
    await join(anna, orgId, ben)
    const team = rid()
    const key = await newKey()
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/teams`, { space: { id: rid(), sealedKey: 'a1.k', meta: 'a1.t' } })).statusCode).toBe(403)
    const t = await req(anna.s, 'POST', `/v1/orgs/${orgId}/teams`, { space: { id: team, sealedKey: await sealForPerson(unb64(anna.pub.boxPublic), key), meta: 'a1.team' } })
    expect(t.statusCode).toBe(201)
    expect(t.json()).toEqual({ space: team, meta: 'a1.team', memberCount: 1 })
    expect((await grant(anna, team, ben, 'editor', key)).statusCode).toBe(201)
    expect((await grant(anna, team, eve, 'viewer', key)).statusCode).toBe(403)
    // even with external sharing allowed a team stays internal
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowExternalSharing: true } })).statusCode).toBe(200)
    expect((await grant(anna, team, eve, 'viewer', key)).statusCode).toBe(403)
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().teams).toEqual([{ space: team, meta: 'a1.team', memberCount: 2 }])
    expect((await req(ben.s, 'GET', '/v1/spaces')).json().find((s: { id: string }) => s.id === team)).toMatchObject({ kind: 'team', org: orgId })
    // team with project → 409, empty → 204
    expect((await req(anna.s, 'POST', `/v1/spaces/${team}/objects`, { id: rid(), kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/teams/${team}`)).statusCode).toBe(409)
    const empty = rid()
    expect((await req(anna.s, 'POST', `/v1/orgs/${orgId}/teams`, { space: { id: empty, sealedKey: 'a1.k', meta: 'a1.t' } })).statusCode).toBe(201)
    expect((await req(ben.s, 'DELETE', `/v1/orgs/${orgId}/teams/${empty}`)).statusCode).toBe(403)
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/teams/${empty}`)).statusCode).toBe(204)
    expect((await req(anna.s, 'GET', `/v1/spaces/${empty}`)).statusCode).toBe(404)
  })

  it('enforces policies: links and external sharing', async () => {
    const anna = await person(h, 'anna@example.org')
    const eve = await person(h, 'eve@example.org')
    const { orgId, space, key } = await org(anna)
    const obj = rid()
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/objects`, { id: obj, kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    // links: allowed → created; forbidden → 403 and existing links unreachable
    const lid = rid(16)
    const lk = await linkKey()
    const body = await sealLink(lk, lid, { v: 1, title: 'x', createdAt: '2026-12-18T10:00:00.000Z', threads: [] })
    expect((await req(anna.s, 'POST', '/v1/links', { id: lid, object: obj, body })).statusCode).toBe(201)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowLinks: false } })).statusCode).toBe(200)
    expect((await req(anna.s, 'POST', '/v1/links', { id: rid(16), object: obj, body })).statusCode).toBe(403)
    expect((await req(anna.s, 'PUT', `/v1/links/${lid}`, { body })).statusCode).toBe(403)
    expect((await req(null, 'GET', `/v1/links/${lid}/body`)).statusCode).toBe(404)
    // external sharing: org space only accepts externals with allowExternalSharing
    expect((await grant(anna, space, eve, 'viewer', key)).statusCode).toBe(403)
    // and projects only leave the organization then
    const own = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space: own.space, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(403)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowExternalSharing: true } })).statusCode).toBe(200)
    expect((await grant(anna, space, eve, 'viewer', key)).statusCode).toBe(201)
    expect((await req(anna.s, 'POST', `/v1/objects/${obj}/move`, { space: own.space, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(200)
  })

  it('policy "Allowed harnesses": default all, save list, distribute to members', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId } = await org(anna)
    await join(anna, orgId, ben)
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().policies.allowedHarnesses).toBeNull()
    const set = await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowedHarnesses: ['codex', 'claude-code', 'codex'] } })
    expect(set.statusCode).toBe(200)
    expect(set.json().policies).toMatchObject({ allowedHarnesses: ['codex', 'claude-code'], allowLinks: true })
    // members get the policy with the list of organizations (for enforcement on their devices)
    expect((await req(ben.s, 'GET', '/v1/orgs')).json()[0].policies.allowedHarnesses).toEqual(['codex', 'claude-code'])
    // other policies do not change the list
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowLinks: false } })).json().policies.allowedHarnesses).toEqual(['codex', 'claude-code'])
    // invalid: empty, wrong type, broken identifier; members may not change it
    for (const bad of [[], 'codex', ['Codex!'], [1]]) expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowedHarnesses: bad } })).statusCode).toBe(400)
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowedHarnesses: null } })).statusCode).toBe(403)
    // back to all
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowedHarnesses: null } })).json().policies.allowedHarnesses).toBeNull()
  })

  it('policy "Artifact connectors": default read-only, set, check, distribute', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId } = await org(anna)
    await join(anna, orgId, ben)
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().policies.artifactConnectors).toEqual({ mode: 'read', hosts: null })
    const set = await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { artifactConnectors: { mode: 'on', hosts: ['MCP.Example.com', '*.linear.app', 'mcp.example.com'] } } })
    expect(set.statusCode).toBe(200)
    expect(set.json().policies.artifactConnectors).toEqual({ mode: 'on', hosts: ['mcp.example.com', '*.linear.app'] })
    expect((await req(ben.s, 'GET', '/v1/orgs')).json()[0].policies.artifactConnectors).toEqual({ mode: 'on', hosts: ['mcp.example.com', '*.linear.app'] })
    // other policies leave it in place
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowLinks: false } })).json().policies.artifactConnectors.mode).toBe('on')
    // change without asking
    const auto = await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { artifactConnectors: { mode: 'auto', hosts: null } } })
    expect(auto.statusCode).toBe(200)
    expect((await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json().policies.artifactConnectors).toEqual({ mode: 'auto', hosts: null })
    for (const bad of [null, 'off', { mode: 'alles' }, { mode: 'on', hosts: [] }, { mode: 'on', hosts: ['*.com'] }, { mode: 'on', hosts: ['http://x.de'] }, { mode: 'read', hosts: [1] }])
      expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { artifactConnectors: bad } })).statusCode).toBe(400)
    expect((await req(ben.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { artifactConnectors: { mode: 'off', hosts: null } } })).statusCode).toBe(403)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { artifactConnectors: { mode: 'off' } } })).json().policies.artifactConnectors).toEqual({ mode: 'off', hosts: null })
  })

  it('there is no guest in org and team spaces', async () => {
    const anna = await person(h, 'anna@example.org')
    const eve = await person(h, 'eve@example.org')
    const { orgId, space, key } = await org(anna)
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowExternalSharing: true } })).statusCode).toBe(200)
    const g = await grantFor(anna.id, space, target(eve), 'guest', 1, key)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, g)).statusCode).toBe(403)
  })

  it('removes an org member from all spaces of the organization and sets rotationDue', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId, space, key } = await org(anna)
    await join(anna, orgId, ben)
    expect((await grant(anna, space, ben, 'editor', key)).statusCode).toBe(201)
    const team = rid()
    expect((await req(anna.s, 'POST', `/v1/orgs/${orgId}/teams`, { space: { id: team, sealedKey: 'a1.k', meta: 'a1.t' } })).statusCode).toBe(201)
    expect((await grant(anna, team, ben, 'editor', key)).statusCode).toBe(201)
    // an own shared space outside the organization stays unaffected
    const own = await sharedSpace(req, anna)
    expect((await grant(anna, own.space, ben, 'viewer', own.key)).statusCode).toBe(201)
    const obj = rid()
    await req(anna.s, 'POST', `/v1/spaces/${space}/objects`, { id: obj, kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })
    await req(anna.s, 'POST', `/v1/objects/${obj}/log`, { entries: [{ id: 'e', body: 'a1.e' }] })

    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/members/${ben.s.accountId}`)).statusCode).toBe(204)
    expect((await req(ben.s, 'GET', '/v1/orgs')).json()).toEqual([])
    expect((await req(ben.s, 'GET', '/v1/spaces')).json().map((s: { id: string }) => s.id)).toEqual([own.space])
    expect((await req(ben.s, 'GET', '/v1/feed')).json().entries).toEqual([])
    for (const s of [space, team]) expect((await req(anna.s, 'GET', `/v1/spaces/${s}/members`)).json()[0].rotationDue).toBe(true)
    expect((await req(anna.s, 'GET', `/v1/spaces/${own.space}/members`)).json()[0].rotationDue).toBe(false)
    expect((await req(anna.s, 'DELETE', `/v1/orgs/${orgId}/members/${ben.s.accountId}`)).statusCode).toBe(404)
  })

  it('demoted org admin loses management rights in org space and team (S-2)', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cara = await person(h, 'cara@example.org')
    const eve = await person(h, 'eve@example.org')
    const { orgId, space, key } = await org(anna)
    await join(anna, orgId, ben, 'admin')
    await join(anna, orgId, cara)
    const team = rid()
    const teamKey = await newKey()
    expect((await req(anna.s, 'POST', `/v1/orgs/${orgId}/teams`, { space: { id: team, sealedKey: await sealForPerson(unb64(anna.pub.boxPublic), teamKey), meta: 'a1.t' } })).statusCode).toBe(201)
    expect((await grant(anna, space, ben, 'admin', key)).statusCode).toBe(201)
    expect((await grant(anna, team, ben, 'admin', teamKey)).statusCode).toBe(201)
    expect((await grant(anna, space, cara, 'viewer', key)).statusCode).toBe(201)
    const obj = rid()
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/objects`, { id: obj, kind: 'project', wrappedKey: 'a1.w', meta: 'a1.m' })).statusCode).toBe(201)
    const own = await sharedSpace(req, ben)
    // as org admin ben may manage
    expect((await grant(ben, team, cara, 'viewer', teamKey)).statusCode).toBe(201)

    // demote: space_members.role stays 'admin', only 'editor' is effective
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}/members/${ben.s.accountId}`, { role: 'member' })).statusCode).toBe(200)
    const spaces = (await req(ben.s, 'GET', '/v1/spaces')).json() as { id: string; role: string }[]
    expect(spaces.find((s) => s.id === space)?.role).toBe('editor')
    expect(spaces.find((s) => s.id === team)?.role).toBe('editor')
    expect((await req(ben.s, 'GET', `/v1/spaces/${team}`)).json().role).toBe('editor')
    for (const s of [space, team]) {
      const k = s === space ? key : teamKey
      expect((await grant(ben, s, cara, 'editor', k)).statusCode).toBe(403)
      expect((await req(ben.s, 'POST', `/v1/spaces/${s}/rotate`, { keyVersion: 2, members: [], objects: [] })).statusCode).toBe(403)
      expect((await req(ben.s, 'DELETE', `/v1/spaces/${s}/members/${cara.s.accountId}`)).statusCode).toBe(403)
    }
    expect((await req(ben.s, 'POST', `/v1/objects/${obj}/move`, { space: own.space, wrappedKey: 'a1.x', keyVersion: 1 })).statusCode).toBe(403)
    // writing as editor stays allowed
    expect((await req(ben.s, 'POST', `/v1/objects/${obj}/log`, { entries: [{ id: 'e1', body: 'a1.e' }] })).statusCode).toBe(200)
    // anna (owner) can now treat ben's stale admin row like that of an editor
    expect((await grant(anna, space, ben, 'editor', key)).statusCode).toBe(200)

    // externals in the org space (without org membership): write at most, never manage – even when granted as admin
    expect((await req(anna.s, 'PATCH', `/v1/orgs/${orgId}`, { policies: { allowExternalSharing: true } })).statusCode).toBe(200)
    expect((await grant(anna, space, eve, 'admin', key)).statusCode).toBe(201)
    expect((await req(eve.s, 'GET', `/v1/spaces/${space}`)).json().role).toBe('editor')
    expect((await req(eve.s, 'POST', `/v1/objects/${obj}/log`, { entries: [{ id: 'e2', body: 'a1.e' }] })).statusCode).toBe(200)
    expect((await req(eve.s, 'POST', `/v1/spaces/${space}/rotate`, {})).statusCode).toBe(403)
  })

  it('leaving: member leaves on their own', async () => {
    const anna = await person(h, 'anna@example.org')
    const cara = await person(h, 'cara@example.org')
    const { orgId, space, key } = await org(anna)
    await join(anna, orgId, cara)
    expect((await grant(anna, space, cara, 'viewer', key)).statusCode).toBe(201)
    expect((await req(cara.s, 'DELETE', `/v1/orgs/${orgId}/members/${cara.s.accountId}`)).statusCode).toBe(204)
    expect((await req(cara.s, 'GET', `/v1/orgs/${orgId}`)).statusCode).toBe(404)
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().members).toHaveLength(1)
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()).toEqual([expect.objectContaining({ account: anna.s.accountId, rotationDue: true })])
  })

  it('emergency access: pseudo account without email, only in spaces of its own organization', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId, space, key } = await org(anna)
    await join(anna, orgId, ben, 'admin')
    const rec = await deriveIdentity(randomBytes(32))
    const recPub = await publicIdentity(rec)
    const endorsement = await endorseRecovery(anna.id, orgId, recPub)
    expect((await req(ben.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement: await endorseRecovery(ben.id, orgId, recPub) })).statusCode).toBe(403)
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: { ...recPub, id: 'falsch' }, endorsement })).statusCode).toBe(400)
    // without, with a foreign signature or one issued for another organization: rejected
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub })).statusCode).toBe(400)
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement: await endorseRecovery(ben.id, orgId, recPub) })).statusCode).toBe(403)
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement: await endorseRecovery(anna.id, 'andere-org', recPub) })).statusCode).toBe(400)
    const r = await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement })
    expect(r.statusCode).toBe(200)
    const account = r.json().account as string
    expect(account).toBe(`org-recovery:${orgId}`)
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json()).toMatchObject({ hasRecovery: true, recovery: { identity: recPub, endorsement } })
    const recTarget = { account, boxPublic: recPub.boxPublic }
    const g = await grantFor(anna.id, space, recTarget, 'admin', 1, key)
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, g)).statusCode).toBe(201)
    const m = (await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json().find((x: { account: string }) => x.account === account)
    expect(m).toMatchObject({ email: '', role: 'admin', identity: recPub })
    // not in foreign spaces
    const own = await sharedSpace(req, anna)
    expect((await req(anna.s, 'POST', `/v1/spaces/${own.space}/members`, await grantFor(anna.id, own.space, recTarget, 'admin', 1, own.key))).statusCode).toBe(403)
    // not findable by email
    expect((await req(anna.s, 'GET', `/v1/accounts/lookup?email=${encodeURIComponent(account)}`)).statusCode).toBe(400)
    // same identity again → nothing changes; new identity → removed from the spaces, key rotation due
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement })).statusCode).toBe(200)
    expect((await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()).toHaveLength(2)
    const rec2 = await publicIdentity(await deriveIdentity(randomBytes(32)))
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: rec2, endorsement: await endorseRecovery(anna.id, orgId, rec2) })).statusCode).toBe(200)
    const after = (await req(anna.s, 'GET', `/v1/spaces/${space}/members`)).json()
    expect(after.map((x: { account: string }) => x.account)).not.toContain(account)
    expect(after[0].rotationDue).toBe(true)
  })

  it('take over emergency access: only with proof of the emergency identity, only the own account, only spaces of the organization', async () => {
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const cara = await person(h, 'cara@example.org')
    const { orgId, space, key } = await org(anna)
    await join(anna, orgId, ben, 'admin')
    await join(anna, orgId, cara, 'member')
    const rec = await deriveIdentity(randomBytes(32))
    const recPub = await publicIdentity(rec)
    expect((await req(anna.s, 'PUT', `/v1/orgs/${orgId}/recovery`, { identity: recPub, endorsement: await endorseRecovery(anna.id, orgId, recPub) })).statusCode).toBe(200)
    const recAcc = `org-recovery:${orgId}`
    expect((await req(anna.s, 'POST', `/v1/spaces/${space}/members`, await grantFor(anna.id, space, { account: recAcc, boxPublic: recPub.boxPublic }, 'admin', 1, key))).statusCode).toBe(201)
    const proof = async (by: Person, signer = rec, at = h.clock.t) => ({ at, sig: await signRecoveryClaim(signer, orgId, by.s.accountId, at) })

    // ben (admin, waiting for keys) with valid proof: gets the sealed grant of the emergency identity
    const keys = await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/keys`, await proof(ben))
    expect(keys.statusCode).toBe(200)
    const entry = keys.json().spaces.find((x: { space: string }) => x.space === space)
    expect(entry.grant.account).toBe(recAcc)
    expect(Buffer.from(await openForPerson(rec, entry.grant.sealedKey))).toEqual(Buffer.from(key))
    // wrong signer, foreign account in the proof, expired, member without admin role
    const other = await deriveIdentity(randomBytes(32))
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/keys`, await proof(ben, other))).statusCode).toBe(403)
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/keys`, await proof(anna))).statusCode).toBe(403)
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/keys`, await proof(ben, rec, h.clock.t - 10 * 60_000))).statusCode).toBe(400)
    expect((await req(cara.s, 'POST', `/v1/orgs/${orgId}/recovery/keys`, await proof(cara))).statusCode).toBe(403)

    // add: own, self-signed grant
    const self = await signGrant(ben.id, { space, account: ben.s.accountId, role: 'admin', keyVersion: 1, sealedKey: await sealForPerson(unb64(ben.pub.boxPublic), key) })
    // role above the own org role, foreign account, foreign signature, space outside: rejected
    const asOwner = await signGrant(ben.id, { space, account: ben.s.accountId, role: 'owner', keyVersion: 1, sealedKey: self.sealedKey })
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben)), grants: [{ space, grant: asOwner }] })).statusCode).toBe(403)
    const forCara = await signGrant(ben.id, { space, account: cara.s.accountId, role: 'editor', keyVersion: 1, sealedKey: self.sealedKey })
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben)), grants: [{ space, grant: forCara }] })).statusCode).toBe(403)
    const byAnna = await signGrant(anna.id, { space, account: ben.s.accountId, role: 'admin', keyVersion: 1, sealedKey: self.sealedKey })
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben)), grants: [{ space, grant: byAnna }] })).statusCode).toBe(403)
    const own = await sharedSpace(req, ben)
    const outside = await signGrant(ben.id, { space: own.space, account: ben.s.accountId, role: 'admin', keyVersion: 1, sealedKey: self.sealedKey })
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben)), grants: [{ space: own.space, grant: outside }] })).statusCode).toBe(403)
    expect((await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben, other)), grants: [{ space, grant: self }] })).statusCode).toBe(403)
    expect((await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json().members.find((m: { account: string }) => m.account === ben.s.accountId).awaitingKeys).toBe(true)

    const ok = await req(ben.s, 'POST', `/v1/orgs/${orgId}/recovery/claim`, { ...(await proof(ben)), grants: [{ space, grant: self }] })
    expect(ok.statusCode).toBe(200)
    expect(ok.json().spaces).toEqual([space])
    expect((await req(ben.s, 'GET', `/v1/orgs/${orgId}`)).json().members.find((m: { account: string }) => m.account === ben.s.accountId).awaitingKeys).toBe(false)
    expect((await req(ben.s, 'GET', `/v1/spaces/${space}`)).json()).toMatchObject({ role: 'admin', grant: self })
  })

  it('calls the hook for tier limits (organizations, seats)', async () => {
    await h.close()
    const calls: string[] = []
    const { limitReached } = await import('../src/app')
    h = await harness(kind, {}, {
      shareLimits: {
        async check(_a, kind) {
          calls.push(kind)
          if (kind === 'seats' && calls.filter((c) => c === 'seats').length > 1) throw limitReached('Alle Plätze sind belegt')
        },
        async orgTier() {
          return 'team'
        },
        async seats() {
          return 2
        },
      },
    })
    const anna = await person(h, 'anna@example.org')
    const ben = await person(h, 'ben@example.org')
    const { orgId, wire } = await org(anna)
    expect(wire.tier).toBe('team')
    const inv = await req(anna.s, 'POST', `/v1/orgs/${orgId}/invites`, { email: ben.s.email, role: 'member' })
    expect(inv.statusCode).toBe(201)
    const acc = await req(ben.s, 'POST', `/v1/invites/${inv.json().id}/accept`)
    expect(acc.statusCode).toBe(402)
    expect(acc.json().code).toBe('limit')
    expect(calls).toEqual(['orgs', 'seats', 'seats'])
    expect((await req(anna.s, 'GET', `/v1/orgs/${orgId}`)).json().seats).toEqual({ used: 1, limit: 2 })
  })
}

describe('Organizations (SQLite)', () => suite('sqlite'))
describe.skipIf(!PG_URL)('Organizations (Postgres)', () => suite('postgres'))
