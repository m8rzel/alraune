// Organizations (phase 4): own space per organization, teams as own spaces, invitations, roles,
// automatic key sharing to waiting members (from admin devices), removal with key change and
// emergency access (the organization's own identity, 24 words). Names are sealed, the server does not see them.
import { randomBytes } from 'node:crypto'
import {
  b64, createRecovery, deriveIdentity, endorseRecovery, entropyToWords, identityId, newKey, normalizeWords, openForPerson, openJson, recoveryToEntropy,
  safetyCode, sealForPerson, sealJson, signGrant, signRecoveryClaim, unb64, verifyGrant, verifyRecoveryEndorsement, wipe,
  type Identity, type InviteWire, type MemberGrant, type MemberWire, type OrgDetailWire, type OrgPolicies, type OrgRole, type OrgWire,
  type PublicIdentityWire, type RecoveryKeysWire, type SpaceRole
} from '@protocol'
import { normalizeArtifactPolicy, parseLivePolicy, writeArtifactPolicies } from './artifact-policy'
import type { IncomingInvite, OrgDetail, OrgPolicies as AppOrgPolicies, OrgSummary, PendingOrg, ProjectShare } from '@shared/api/share'
import { HARNESS_IDS } from '@shared/types'
import type { Repo } from '../db/repo'
import type { SyncEngine } from './engine'
import { normalizeAllowed, readHarnessPolicy, writeHarnessPolicy } from './harness-policy'
import { SyncHttpError } from './client'
import { canManage } from './keyring'
import { combineRecovery, splitRecovery, type RecoveryPart } from './org-shares'
import { LOCAL_CODE_POLICY, newSpaceId, type ShareService } from './share'
import { t } from '@shared/i18n'

/** Role in the organization → role in its spaces */
export function spaceRoleFor(role: OrgRole): SpaceRole {
  return role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'editor'
}

/** Who can share the keys with a waiting member: first owners, then admins – only with a key identity */
export function approverOf<M extends { role: OrgRole; identity: unknown; awaitingKeys: boolean }>(members: M[]): M | null {
  const ready = members.filter((m) => !!m.identity && !m.awaitingKeys)
  return ready.find((m) => m.role === 'owner') ?? ready.find((m) => m.role === 'admin') ?? null
}

const orgMetaAad = (orgId: string): string => `${orgId}/meta`
const spaceMetaAad = (spaceId: string): string => `${spaceId}/meta`
const LOCKED_NAME = 'Organization (waiting for key)'
const recoveryAccountOf = (orgId: string): string => `org-recovery:${orgId}`

/** Errors around the owner's signature over the emergency identity (the UI shows the text) */
export const RECOVERY_UNSIGNED = 'The emergency access is not signed by the owner – this device won\'t give it any keys. Ask the owner to set it up again.'
export const RECOVERY_BAD_SIG = 'The server returned an emergency identity without a valid signature from the owner – rejected, this device won\'t give it any keys.'
export const RECOVERY_REVOKED = 'The server returned an emergency identity that has since been replaced – rejected, this device won\'t give it any keys.'
export const RECOVERY_UNTRUSTED = 'The emergency identity is signed by a key that isn\'t confirmed as the owner here – compare the owner\'s safety code first.'

/** Verify the words of the check (like SyncEngine.confirmKey) */
export function checkWords(words: string[], check: Record<number, string>): boolean {
  const idx = Object.keys(check).map(Number)
  return idx.length >= 3 && idx.every((i) => i >= 0 && i < 24 && normalizeWords(check[i] ?? '') === words[i])
}


export class OrgService {
  private recovery: { orgId: string; entropy: Uint8Array; words: string; parts: RecoveryPart[] | null } | null = null
  private lastMaintain = 0
  private dirty = true

  constructor(private engine: SyncEngine, private share: ShareService, private repo: Repo, private emit: () => void) {
    engine.onSynced(() => this.maintain())
    engine.onLive((m) => {
      if (m.type === 'orgs' || m.type === 'spaces') this.dirty = true
    })
    // Code confirmed: whoever was only waiting for that gets the keys now – not only at the next maintenance (up to 1 minute)
    share.onVerified(() => {
      this.dirty = true
      void this.maintain().catch((e) => console.warn('[orgs] Granting access after code confirmation failed:', e instanceof Error ? e.message : e))
    })
  }

  private api() {
    return this.engine.http()
  }

  private async nameOf(spaceId: string, meta: string, aad: string): Promise<string | null> {
    if (!meta) return null
    try {
      return (await openJson<{ name: string }>(await this.engine.spaceKey(spaceId), meta, aad)).name
    } catch {
      return null
    }
  }

  private summary(o: OrgWire, name: string | null): OrgSummary {
    return { id: o.id, name: name ?? t(LOCKED_NAME), role: o.role, tier: o.tier, memberCount: this.engine.space(o.space)?.memberCount ?? 0, locked: name === null }
  }

  async list(): Promise<OrgSummary[]> {
    if (this.engine.phase() !== 'ready') return []
    const orgs = await this.api().req<OrgWire[]>('GET', '/v1/orgs')
    await this.engine.refreshSpaces()
    this.syncHarnessPolicy(orgs)
    const out: OrgSummary[] = []
    for (const o of orgs) out.push(this.summary(o, await this.nameOf(o.space, o.meta, orgMetaAad(o.id))))
    return out
  }

  /**
   * Cache the "Allowed harnesses" policy for this device (also applies offline and right after startup):
   * organization → allowed list, project → organization (from the synced spaces of the organizations and teams).
   */
  syncHarnessPolicy(orgs: OrgWire[]): boolean {
    const ids = new Set(orgs.map((o) => o.id))
    const projects: Record<string, string> = {}
    for (const sp of this.engine.spaceList()) {
      if (!sp.org || !ids.has(sp.org)) continue
      for (const r of this.engine.objectRowsIn(sp.id)) if (r.local_kind === 'project' && r.active) projects[r.local_id] = sp.org
    }
    const next = { orgs: Object.fromEntries(orgs.map((o) => [o.id, normalizeAllowed(o.policies?.allowedHarnesses)])), projects }
    const artifacts = writeArtifactPolicies(this.repo, Object.fromEntries(orgs.map((o) => [o.id, normalizeArtifactPolicy(o.policies?.artifactConnectors)])))
    if (JSON.stringify(next) === JSON.stringify(readHarnessPolicy(this.repo))) return artifacts
    writeHarnessPolicy(this.repo, next)
    return true
  }

  private async detailWire(orgId: string): Promise<OrgDetailWire> {
    return this.api().req<OrgDetailWire>('GET', `/v1/orgs/${encodeURIComponent(orgId)}`)
  }

  async get(orgId: string): Promise<OrgDetail> {
    const me = await this.engine.me()
    const d = await this.detailWire(orgId)
    await this.engine.refreshSpaces()
    const verified = this.engine.verified()
    const myKeys = { signPublic: b64(me.identity.signPublic), boxPublic: b64(me.identity.boxPublic) }
    const members = []
    for (const m of d.members) {
      const self = m.account === me.account
      // Verify identity (identifier matches the key) and remember it for "code matches"
      if (!self && m.identity && !(await this.share.remember(m.account, m.identity))) continue
      const sign = m.identity?.signPublic ?? null
      members.push({
        account: m.account, email: m.email, role: m.role,
        safetyCode: !self && m.identity ? await safetyCode(myKeys, m.identity) : null,
        verified: self || (!!sign && verified[m.account]?.signPublic === sign),
        awaitingKeys: m.awaitingKeys, self
      })
    }
    const teams = []
    for (const t of d.teams) {
      const tm = await this.api().req<MemberWire[]>('GET', `/v1/spaces/${encodeURIComponent(t.space)}/members`).catch(() => [] as MemberWire[])
      teams.push({ id: t.space, name: (await this.nameOf(t.space, t.meta, spaceMetaAad(t.space))) ?? 'Team', memberCount: t.memberCount, members: tm.map((m) => ({ account: m.account, email: m.email })) })
    }
    const spaces = [d.space, ...d.teams.map((t) => t.space)]
    const projects = []
    for (const sid of spaces) {
      for (const r of this.engine.objectRowsIn(sid)) {
        const p = this.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(r.local_id) as { name: string } | undefined
        if (p) projects.push({ id: r.local_id, name: p.name, teamId: sid === d.space ? null : sid })
      }
    }
    const name = await this.nameOf(d.space, d.meta, orgMetaAad(d.id))
    // Admins give the emergency identity keys – before that it must count here as signed by the owner
    let recoveryProblem: string | null = null
    if (d.hasRecovery && d.role !== 'member') recoveryProblem = await this.trustedRecovery(d).then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)))
    return { ...this.summary(d, name), memberCount: d.members.length, members, teams, invites: d.invites.map((i) => ({ id: i.id, email: i.email, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt })), policies: { ...d.policies, allowedHarnesses: normalizeAllowed(d.policies.allowedHarnesses), artifactConnectors: normalizeArtifactPolicy(d.policies.artifactConnectors) }, hasRecovery: d.hasRecovery, recoveryProblem, seats: d.seats, projects }
  }

  async create(name: string): Promise<OrgSummary> {
    const n = name.trim()
    if (!n) throw new Error(t('Please enter a name'))
    const me = await this.engine.me()
    const id = 'org_' + b64(randomBytes(12))
    const spaceId = newSpaceId()
    const key = await newKey()
    const sealedKey = await sealForPerson(me.identity.boxPublic, key)
    const meta = await sealJson(key, { name: n }, orgMetaAad(id))
    const o = await this.api().req<OrgWire>('POST', '/v1/orgs', { id, meta, space: { id: spaceId, sealedKey } })
    await this.share.adoptOwnSpace(o.space ?? spaceId, key, sealedKey)
    this.emit()
    return this.summary(o, n)
  }

  async rename(orgId: string, name: string): Promise<OrgSummary> {
    const n = name.trim()
    if (!n) throw new Error(t('Please enter a name'))
    const d = await this.detailWire(orgId)
    const meta = await sealJson(await this.engine.spaceKey(d.space), { name: n }, orgMetaAad(orgId))
    const o = await this.api().req<OrgWire>('PATCH', `/v1/orgs/${encodeURIComponent(orgId)}`, { meta })
    this.emit()
    return this.summary(o, n)
  }

  private localCodePolicy(): Record<string, boolean> {
    return this.repo.getSetting<Record<string, boolean>>(LOCAL_CODE_POLICY, {})
  }

  /**
   * Security code before sharing: applies if the server reports it OR this device knows it that way (default: yes).
   * A value from the server can only tighten the rule, never weaken it.
   */
  private requireCode(orgId: string, server: OrgPolicies): boolean {
    return server.requireSafetyCode || (this.localCodePolicy()[orgId] ?? true)
  }

  async setPolicies(orgId: string, p: AppOrgPolicies): Promise<OrgDetail> {
    let allowedHarnesses: string[] | null = normalizeAllowed(p.allowedHarnesses)
    if (allowedHarnesses && allowedHarnesses.length === 0) throw new Error(t('At least one harness must stay allowed'))
    // Identifiers this app version does not know (newer harnesses) are kept instead of silently disappearing
    if (allowedHarnesses) {
      const raw = (await this.detailWire(orgId)).policies.allowedHarnesses ?? []
      const known = new Set<string>(HARNESS_IDS)
      allowedHarnesses = [...allowedHarnesses, ...raw.filter((h) => !known.has(h))]
    }
    const artifactConnectors = parseLivePolicy(p.artifactConnectors)
    if (!artifactConnectors) throw new Error(t('Invalid connector setting for live pages (hosts like mcp.example.com or *.example.com)'))
    const policies = { requireSafetyCode: !!p.requireSafetyCode, allowLinks: !!p.allowLinks, allowExternalSharing: !!p.allowExternalSharing, allowedHarnesses, artifactConnectors }
    try {
      await this.api().req('PATCH', `/v1/orgs/${encodeURIComponent(orgId)}`, { policies })
    } catch (e) {
      // Server without the "without asking" level (older than the app): report understandably instead of its error message
      if (artifactConnectors.mode === 'auto' && e instanceof SyncHttpError && e.status === 400)
        throw new Error(t('The server doesn\'t support “Read and change without asking” yet – please choose it again after the next server update'))
      throw e
    }
    await this.list().catch(() => undefined)
    this.repo.setSetting(LOCAL_CODE_POLICY, { ...this.localCodePolicy(), [orgId]: policies.requireSafetyCode })
    this.emit()
    return this.get(orgId)
  }

  async invite(orgId: string, email: string, role: OrgRole): Promise<OrgDetail> {
    const e = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(t('Please enter a valid email address'))
    await this.api().req('POST', `/v1/orgs/${encodeURIComponent(orgId)}/invites`, { email: e, role })
    this.emit()
    return this.get(orgId)
  }

  async cancelInvite(orgId: string, inviteId: string): Promise<OrgDetail> {
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/invites/${encodeURIComponent(inviteId)}`)
    this.emit()
    return this.get(orgId)
  }

  async invites(): Promise<IncomingInvite[]> {
    if (this.engine.phase() !== 'ready') return []
    const list = await this.api().req<InviteWire[]>('GET', '/v1/invites')
    // The name is sealed with the organization's key – which is only available after accepting
    return list.map((i) => ({ id: i.id, orgName: null, role: i.role, invitedBy: i.invitedBy, expiresAt: i.expiresAt }))
  }

  async accept(inviteId: string): Promise<OrgSummary> {
    const o = await this.api().req<OrgWire>('POST', `/v1/invites/${encodeURIComponent(inviteId)}/accept`, {})
    await this.engine.refreshSpaces().catch(() => undefined)
    this.emit()
    return this.summary(o, await this.nameOf(o.space, o.meta, orgMetaAad(o.id)))
  }

  async setRole(orgId: string, account: string, role: OrgRole): Promise<OrgDetail> {
    await this.api().req('PATCH', `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(account)}`, { role })
    // Update the role in the organization's space (admins need admin there to change keys)
    const d = await this.detailWire(orgId)
    const m = d.members.find((x) => x.account === account)
    const codeOk = !!m?.identity && (!this.requireCode(orgId, d.policies) || this.engine.verified()[account]?.signPublic === m.identity.signPublic)
    if (m?.identity && codeOk && !m.awaitingKeys && canManage(this.engine.space(d.space)?.role)) {
      await this.share.grant(d.space, account, spaceRoleFor(role), m.identity).catch((e) => console.warn('[orgs] Role in space not updated:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /** Remove a member (the server removes them from all team and org spaces); then key change */
  async removeMember(orgId: string, account: string): Promise<OrgDetail> {
    const d = await this.detailWire(orgId)
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(account)}`)
    await this.engine.refreshSpaces()
    for (const sid of [d.space, ...d.teams.map((t) => t.space)]) {
      if (!canManage(this.engine.space(sid)?.role)) continue
      await this.engine.run(() => this.share.rotate(sid)).catch((e) => console.warn('[orgs] Key rotation postponed:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /**
   * Organizations I have joined but whose key is still missing. An admin device can share it –
   * by default only once my security code is confirmed there (requireCode applies on the admin device, also locally).
   */
  async waiting(): Promise<PendingOrg[]> {
    if (this.engine.phase() !== 'ready') return []
    const me = await this.engine.me()
    const myKeys = { signPublic: b64(me.identity.signPublic), boxPublic: b64(me.identity.boxPublic) }
    const orgs = await this.api().req<OrgWire[]>('GET', '/v1/orgs')
    const out: PendingOrg[] = []
    for (const o of orgs) {
      const d = await this.detailWire(o.id).catch(() => null)
      if (!d || !d.members.find((m) => m.account === me.account)?.awaitingKeys) continue
      const by = approverOf(d.members.filter((m) => m.account !== me.account))
      const known = !!by?.identity && (await this.share.remember(by.account, by.identity))
      out.push({ orgId: o.id, role: o.role, waiting: { by: by?.email ?? null, reason: 'code', safetyCode: known && by?.identity ? await safetyCode(myKeys, by.identity) : null } })
    }
    return out
  }

  async leave(orgId: string): Promise<boolean> {
    const me = await this.engine.me()
    const d = await this.detailWire(orgId)
    if (d.role === 'owner' && d.members.filter((m) => m.role === 'owner').length <= 1) throw new Error(t('As the only owner, please make someone else an owner first'))
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(me.account)}`)
    // Projects stay locally as a copy
    for (const sid of [d.space, ...d.teams.map((t) => t.space)]) for (const r of this.engine.objectRowsIn(sid)) this.engine.forgetObject(r.object_id)
    await this.engine.refreshSpaces()
    this.emit()
    return true
  }

  async createTeam(orgId: string, name: string): Promise<OrgDetail> {
    const n = name.trim()
    if (!n) throw new Error(t('Please enter a name'))
    const me = await this.engine.me()
    const id = newSpaceId()
    const key = await newKey()
    const sealedKey = await sealForPerson(me.identity.boxPublic, key)
    const meta = await sealJson(key, { name: n }, spaceMetaAad(id))
    await this.api().req('POST', `/v1/orgs/${encodeURIComponent(orgId)}/teams`, { space: { id, sealedKey, meta } })
    await this.share.adoptOwnSpace(id, key, sealedKey)
    // Emergency access is a member of all of the organization's spaces
    await this.grantRecovery(orgId, [id]).catch((e) => console.warn('[orgs] Emergency access not added to the team:', e instanceof Error ? e.message : e))
    this.emit()
    return this.get(orgId)
  }

  async deleteTeam(orgId: string, teamId: string): Promise<OrgDetail> {
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/teams/${encodeURIComponent(teamId)}`)
    await this.engine.refreshSpaces()
    this.emit()
    return this.get(orgId)
  }

  async setTeamMember(orgId: string, teamId: string, account: string, on: boolean): Promise<OrgDetail> {
    const d = await this.detailWire(orgId)
    if (!d.teams.some((t) => t.space === teamId)) throw new Error(t('Team not found'))
    const m = d.members.find((x) => x.account === account)
    if (!m) throw new Error(t('Only members of the organization can join a team'))
    if (on) {
      if (!m.identity) throw new Error(t('This person doesn\'t have a key yet'))
      if (this.requireCode(orgId, d.policies) && this.engine.verified()[account]?.signPublic !== m.identity.signPublic) {
        throw new Error(t('The organization requires comparing the safety code first'))
      }
      await this.share.grant(teamId, account, spaceRoleFor(m.role), m.identity)
    } else {
      await this.api().req('DELETE', `/v1/spaces/${encodeURIComponent(teamId)}/members/${encodeURIComponent(account)}`)
      await this.engine.run(() => this.share.rotate(teamId)).catch((e) => console.warn('[orgs] Key rotation postponed:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /** Move a project into the organization (optionally a team); orgId null = back into the private space */
  async moveProject(projectId: string, orgId: string | null, teamId: string | null): Promise<ProjectShare> {
    let target: string
    if (orgId === null) target = await this.engine.privateSpaceId()
    else {
      const d = await this.detailWire(orgId)
      if (teamId && !d.teams.some((t) => t.space === teamId)) throw new Error(t('Team not found'))
      target = teamId ?? d.space
    }
    await this.engine.ensureObject(projectId)
    await this.engine.run(async () => {
      await this.engine.refreshSpaces()
      const row = this.engine.objectRow(projectId)!
      const from = this.engine.space(row.space_id)
      if (from && from.kind !== 'private' && !canManage(from.role)) throw new Error(t('Only owners and admins can move the project'))
      if (!canManage(this.engine.space(target)?.role) && this.engine.space(target)?.kind !== 'private') throw new Error(t('You don\'t have the rights for this in the organization'))
      await this.share.moveObject(row, target)
    })
    await this.list().catch(() => undefined)
    this.emit()
    return this.share.get(projectId)
  }

  // ---------- Emergency access ----------

  async createRecovery(orgId: string): Promise<{ words: string[] }> {
    const d = await this.detailWire(orgId)
    if (d.role !== 'owner') throw new Error(t('Only owners can set up emergency access'))
    this.cancelRecovery()
    const r = await createRecovery()
    this.recovery = { orgId, entropy: r.entropy, words: r.words, parts: null }
    return { words: r.words.split(' ') }
  }

  cancelRecovery(): void {
    if (this.recovery) wipe(this.recovery.entropy)
    this.recovery = null
  }

  /** Only during setup (for a kit) */
  recoveryWords(orgId: string): string[] | null {
    return this.recovery?.orgId === orgId ? this.recovery.words.split(' ') : null
  }

  /** Part `index` (0–2) of the split words, only during setup (for a kit) */
  recoveryPart(orgId: string, index: number): RecoveryPart | null {
    return this.recovery?.orgId === orgId ? (this.recovery.parts?.[index] ?? null) : null
  }

  /** During setup: split the words into 3 parts (2 suffice), e.g. for three admins */
  async splitRecovery(orgId: string): Promise<{ parts: RecoveryPart[] }> {
    const r = this.recovery
    if (!r || r.orgId !== orgId) throw new Error(t('Please create the emergency access again'))
    r.parts ??= await splitRecovery(r.entropy)
    return { parts: r.parts }
  }

  /** Check: without `part` against the 24 words, otherwise against the words of this part */
  async confirmRecovery(orgId: string, check: Record<number, string>, part?: number): Promise<OrgDetail> {
    const r = this.recovery
    if (!r || r.orgId !== orgId) throw new Error(t('Please create the emergency access again'))
    const expected = part === undefined ? r.words.split(' ') : r.parts?.[part]?.words
    if (!expected) throw new Error(t('This part doesn\'t exist'))
    if (!checkWords(expected, check)) throw new Error(t('The words don\'t match – please compare again'))
    const id = await deriveIdentity(r.entropy)
    try {
      const pub = { id: await identityId(id.signPublic), boxPublic: b64(id.boxPublic), signPublic: b64(id.signPublic) }
      // Signed with the own identity: other admin devices use it to verify that the server does not slip in a foreign identity
      const me = await this.engine.me()
      const endorsement = await endorseRecovery(me.identity, orgId, pub)
      await this.api().req('PUT', `/v1/orgs/${encodeURIComponent(orgId)}/recovery`, { identity: pub, endorsement })
      // Newly set up: the just derived identity replaces one remembered here earlier
      this.share.replaceRecoveryIdentity(recoveryAccountOf(orgId), pub)
      const d = await this.detailWire(orgId)
      await this.grantRecovery(orgId, [d.space, ...d.teams.map((t) => t.space)], pub)
    } finally {
      // Words and derived keys are not left lying around anywhere – not even if a step fails
      wipe(r.entropy, id.boxSecret, id.signSecret)
      this.recovery = null
    }
    this.emit()
    return this.get(orgId)
  }

  /**
   * Assemble the emergency access from at least 2 parts and take back access with it: open the grants to
   * the emergency identity, reseal the space keys to the own account and register them signed.
   * Only valid if the derived identity is exactly the stored one (the library does not check the result itself).
   * The server only sees sealed keys and signatures in the process.
   */
  async restoreRecovery(orgId: string, parts: { tag: number; words: string }[]): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    return this.restoreWith(orgId, () => combineRecovery(parts), t('The parts don\'t match this organization\'s emergency access – check other parts or code numbers'))
  }

  /** Like restoreRecovery, but with the 24 emergency words in one piece (emergency access kept without splitting) */
  async restoreRecoveryWords(orgId: string, words: string): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    return this.restoreWith(
      orgId,
      async () => {
        try {
          return recoveryToEntropy(words)
        } catch {
          throw new Error(t('The words don\'t fit together – please check for typos'))
        }
      },
      t('These words don\'t belong to this organization\'s emergency access – maybe an older version or the words of a part?')
    )
  }

  private async restoreWith(orgId: string, entropyOf: () => Promise<Uint8Array>, mismatch: string): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    const d = await this.detailWire(orgId)
    const registered = d.recovery?.identity
    if (!d.hasRecovery || !registered) throw new Error(t('No emergency access is set up for this organization'))
    if (d.role === 'member') throw new Error(t('Only the organization\'s owners and admins can use the emergency access'))
    const entropy = await entropyOf()
    let id: Identity | null = null
    try {
      id = await deriveIdentity(entropy)
      const ok = (await identityId(id.signPublic)) === registered.id && b64(id.boxPublic) === registered.boxPublic && b64(id.signPublic) === registered.signPublic
      if (!ok) throw new Error(mismatch)
      const words = entropyToWords(entropy).split(' ')
      const regained = await this.regainAccess(d, id, registered)
      return { words, regained }
    } finally {
      wipe(entropy)
      if (id) wipe(id.boxSecret, id.signSecret)
    }
  }

  /** Take over access with the emergency identity (see restoreRecovery); returns how many spaces and projects are open again */
  private async regainAccess(d: OrgDetailWire, rec: Identity, recPub: PublicIdentityWire): Promise<{ spaces: number; projects: number }> {
    const me = await this.engine.me()
    const account = recoveryAccountOf(d.id)
    const path = `/v1/orgs/${encodeURIComponent(d.id)}/recovery`
    const proof = async () => {
      // Timestamp by the server's clock: the proof is only valid for 5 minutes – a wrong device clock would otherwise make it fail
      const at = Math.round(this.engine.serverNow())
      return { at, sig: await signRecoveryClaim(rec, d.id, me.account, at) }
    }
    const r = await this.api().req<RecoveryKeysWire>('POST', `${path}/keys`, await proof())
    const ours = new Set([d.space, ...d.teams.map((t) => t.space)])
    const grants: { space: string; grant: MemberGrant }[] = []
    const keys: { space: string; version: number; key: Uint8Array }[] = []
    const kept: string[] = []
    for (const s of r.spaces) {
      const g = s.grant
      if (!ours.has(s.space) || !g || g.account !== account || g.keyVersion !== s.keyVersion || !(await verifyGrant(g, s.space))) continue
      let key: Uint8Array
      try {
        key = await openForPerson(rec, g.sealedKey)
      } catch {
        continue
      }
      if (key.length !== 32) continue
      // An already existing key of this version stays: a slipped-in grant must never replace it
      if (this.engine.hasSpaceKey(s.space, s.keyVersion)) {
        wipe(key)
        kept.push(s.space)
        continue
      }
      const sealedKey = await sealForPerson(me.identity.boxPublic, key)
      grants.push({ space: s.space, grant: await signGrant(me.identity, { space: s.space, account: me.account, role: spaceRoleFor(d.role), keyVersion: s.keyVersion, sealedKey }) })
      keys.push({ space: s.space, version: s.keyVersion, key })
    }
    if (!grants.length && !kept.length) throw new Error(t('The emergency access couldn\'t open any space of the organization – the emergency identity doesn\'t have keys there yet'))
    if (grants.length) await this.api().req('POST', `${path}/claim`, { ...(await proof()), grants })
    for (const k of keys) this.engine.rememberSpaceKey(k.space, k.version, k.key)
    // Derived ourselves from the words: from now on known on this device (key changes, new teams)
    this.share.replaceRecoveryIdentity(account, recPub)
    await this.engine.refreshSpaces()
    await this.engine.syncNow().catch((e) => console.warn('[orgs] Sync after emergency access:', e instanceof Error ? e.message : e))
    this.dirty = true
    this.emit()
    const spaces = [...keys.map((k) => k.space), ...kept]
    const projects = spaces.reduce((n, sp) => n + this.engine.objectRowsIn(sp).filter((x) => x.local_kind === 'project').length, 0)
    return { spaces: spaces.length, projects }
  }

  /**
   * Emergency identity as the server reports it – only if this device can trust it: already known here (set up
   * ourselves, derived from the words or verified earlier) or signed by the owner whose key is valid here
   * (security code confirmed, gave keys ourselves or pinned as issuer of the org keys). Otherwise an error.
   */
  async trustedRecovery(d: OrgDetailWire): Promise<PublicIdentityWire> {
    const rec = d.recovery
    if (!d.hasRecovery || !rec) throw new Error(t('No emergency access is set up for this organization'))
    const account = recoveryAccountOf(d.id)
    if ((await identityId(unb64(rec.identity.signPublic)).catch(() => '')) !== rec.identity.id) throw new Error(t(RECOVERY_BAD_SIG))
    const kn = this.share.knownKey(account)
    if (kn && kn.signPublic === rec.identity.signPublic && kn.boxPublic === rec.identity.boxPublic) return rec.identity
    // An identity already replaced here never comes back (old owner confirmation from an earlier server state)
    if (this.share.recoveryRevoked(account).includes(rec.identity.signPublic)) throw new Error(t(RECOVERY_REVOKED))
    if (!rec.endorsement) throw new Error(t(RECOVERY_UNSIGNED))
    if (!(await verifyRecoveryEndorsement(rec.endorsement, d.id, rec.identity))) throw new Error(t(RECOVERY_BAD_SIG))
    const by = rec.endorsement.bySign
    const me = await this.engine.me()
    const self = b64(me.identity.signPublic) === by
    const owner = d.members.find((m) => m.role === 'owner' && m.identity?.signPublic === by && m.identity.id === rec.endorsement!.by)
    if (!self && !(owner && this.share.trustsSigner(owner.account, by, d.space))) throw new Error(t(RECOVERY_UNTRUSTED))
    this.share.replaceRecoveryIdentity(account, rec.identity)
    return rec.identity
  }

  /** Add the emergency identity as admin to spaces (pseudo account org-recovery:<org>) – only a verified one (trustedRecovery) */
  private async grantRecovery(orgId: string, spaces: string[], pub?: { id: string; boxPublic: string; signPublic: string }): Promise<void> {
    const account = recoveryAccountOf(orgId)
    let identity = pub
    if (!identity) {
      const d = await this.detailWire(orgId)
      if (!d.hasRecovery) return
      identity = await this.trustedRecovery(d)
    }
    for (const sid of spaces) if (canManage(this.engine.space(sid)?.role)) await this.share.grant(sid, account, 'admin', identity)
  }

  // ---------- Maintenance (admin devices) ----------

  /** Give waiting members the space keys (with requireSafetyCode only after a confirmed code) */
  async maintain(force = false): Promise<void> {
    if (this.engine.phase() !== 'ready') return
    if (!force && !this.dirty && Date.now() - this.lastMaintain < 60_000) return
    this.lastMaintain = Date.now()
    this.dirty = false
    const orgs = await this.api().req<OrgWire[]>('GET', '/v1/orgs').catch(() => null)
    if (!orgs) return
    let changed = this.syncHarnessPolicy(orgs)
    for (const o of orgs) {
      if (o.role === 'member' || !canManage(this.engine.space(o.space)?.role)) continue
      const d = await this.detailWire(o.id).catch(() => null)
      if (!d) continue
      // Verify and remember the emergency identity so key changes can include it (the UI shows errors)
      if (d.hasRecovery) await this.trustedRecovery(d).catch(() => undefined)
      const verified = this.engine.verified()
      for (const m of d.members) {
        if (!m.awaitingKeys || !m.identity) continue
        if (this.requireCode(o.id, d.policies) && verified[m.account]?.signPublic !== m.identity.signPublic) continue
        try {
          await this.share.grant(d.space, m.account, spaceRoleFor(m.role), m.identity)
          changed = true
        } catch (e) {
          console.warn('[orgs] Granting access to a waiting member failed:', e instanceof Error ? e.message : e)
        }
      }
    }
    if (changed) this.emit()
  }
}
