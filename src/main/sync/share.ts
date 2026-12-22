// Sharing with people (phase 2): members, roles, security codes, moving into a shared space,
// removal with key change, leaving. Crypto design: docs/CRYPTO.md, contract: packages/protocol/src/wire-share.ts.
import { randomBytes } from 'node:crypto'
import {
  b64, identityId, newKey, safetyCode, sealForPerson, sealJson, signGrant, unb64,
  type AccountLookup, type MemberWire, type SpaceRole
} from '@protocol'
import type { DocKey } from './collab-local'
import type { ArtifactKey, ArtifactRights, ArtifactRole, ProjectShare, ShareMember, ShareRole, SharedWithMe } from '@shared/api/share'
import type { Repo } from '../db/repo'
import { stampAuthors } from './records'
import { SyncHttpError } from './client'
import { VERIFIED_KEY, type ObjectRow, type SyncEngine, type VerifiedMap } from './engine'
import { buildRotation, canManage, wrapContentKey } from './keyring'
import type { LinkService } from './links'
import { hullRow, isHull } from './pieces'
import { t } from '@shared/i18n'

/** Interval of maintenance (key changes, grants), unless a live notification pushes for it */
const MAINTAIN_EVERY_MS = 60_000
/**
 * Keys of other people known on this device (shared to them or confirmed via code). Key changes
 * encrypt only to these – never to an identity reported by the server alone.
 */
export const KNOWN_KEYS = 'sync.knownIdentities'
/** Per organization, the rule "Security code before sharing" set on this device (default: on) */
export const LOCAL_CODE_POLICY = 'sync.orgCodePolicy'
type KnownMap = Record<string, { signPublic: string; boxPublic: string }>

export const newSpaceId = (): string => 'spc_' + b64(randomBytes(12))

export function scopeOf(kind: string | undefined): ProjectShare['scope'] {
  if (kind === 'private') return 'private'
  if (kind === 'shared') return 'shared'
  if (kind === 'team' || kind === 'org') return 'org'
  return 'local'
}

export function localShare(projectId: string): ProjectShare {
  return { projectId, scope: 'local', orgId: null, myRole: 'owner', members: [], links: [], rotationDue: false }
}

/** Does a person's confirmed key no longer match the one the server delivers now? */
export function keyChanged(verified: VerifiedMap, account: string, signPublic: string): boolean {
  const v = verified[account]
  return !!v && v.signPublic !== signPublic
}

const ARTIFACT_KEY_RE = /^(doc|design):[A-Za-z0-9_-]{1,80}$/
function checkArtifactKey(k: string): void {
  if (!ARTIFACT_KEY_RE.test(k)) throw new Error(t('Invalid artifact'))
}
const canWriteRole = (r: ShareRole): boolean => r === 'owner' || r === 'admin' || r === 'editor'

export interface ShareDeps {
  repo: Repo
  emit(): void
}

const RECOVERY_REVOKED_KEY = 'share.recoveryRevoked'

export class ShareService {
  /** Last seen identities (account → identifier, signPublic), basis for "code matches" */
  private seen = new Map<string, { identity: string; signPublic: string; boxPublic: string }>()
  private lastMaintain = 0
  private dirty = true
  private verifiedListeners: ((account: string) => void)[] = []
  links: LinkService | null = null

  constructor(private engine: SyncEngine, private deps: ShareDeps) {
    engine.onSynced(() => this.maintain())
    engine.onLive((m) => {
      if (m.type === 'spaces' || m.type === 'orgs') this.dirty = true
      this.deps.emit()
    })
  }

  private ready(): boolean {
    return this.engine.phase() === 'ready'
  }

  private async safety(other: { signPublic: string; boxPublic: string }): Promise<string> {
    const me = await this.engine.me()
    return safetyCode({ signPublic: b64(me.identity.signPublic), boxPublic: b64(me.identity.boxPublic) }, other)
  }

  private isVerified(account: string, signPublic: string | null | undefined): boolean {
    return !!signPublic && this.engine.verified()[account]?.signPublic === signPublic
  }

  /** Remember a person's identity – but only if identifier and key match */
  async remember(account: string, identity: { id: string; signPublic: string; boxPublic: string } | null): Promise<boolean> {
    if (!identity) return false
    try {
      if ((await identityId(unb64(identity.signPublic))) !== identity.id) return false
    } catch {
      return false
    }
    this.seen.set(account, { identity: identity.id, signPublic: identity.signPublic, boxPublic: identity.boxPublic })
    return true
  }

  private known(): KnownMap {
    return this.deps.repo.getSetting<KnownMap>(KNOWN_KEYS, {})
  }

  private rememberKnown(account: string, identity: { signPublic: string; boxPublic: string }): void {
    const k = this.known()
    const cur = k[account]
    if (cur?.signPublic === identity.signPublic && cur.boxPublic === identity.boxPublic) return
    this.deps.repo.setSetting(KNOWN_KEYS, { ...k, [account]: { signPublic: identity.signPublic, boxPublic: identity.boxPublic } })
  }

  /** Key of an account known on this device (shared by ourselves or confirmed) */
  knownKey(account: string): { signPublic: string; boxPublic: string } | null {
    return this.known()[account] ?? null
  }

  /**
   * Does this device trust a person's signing key? Yes, if their security code is confirmed here, this device
   * gave them keys itself or they issued the grant for `spaceId` that was accepted here.
   */
  trustsSigner(account: string, signPublic: string, spaceId: string): boolean {
    return this.isVerified(account, signPublic) || this.known()[account]?.signPublic === signPublic || this.engine.grantPins(spaceId).includes(signPublic)
  }

  /**
   * Remember an emergency identity: derived ourselves from the words or with a valid signature of an owner confirmed
   * here (orgs.trustedRecovery); it replaces a previously remembered one. Only for emergency pseudo accounts – for people
   * a key change remains a reason to abort.
   */
  /** Emergency identities (signing keys) of an emergency account already replaced here */
  recoveryRevoked(account: string): string[] {
    return this.deps.repo.getSetting<Record<string, string[]>>(RECOVERY_REVOKED_KEY, {})[account] ?? []
  }

  replaceRecoveryIdentity(account: string, identity: { signPublic: string; boxPublic: string }): void {
    if (!account.startsWith('org-recovery:')) throw new Error(t('Only for an organization\'s emergency access'))
    // remember the previous one as replaced: a server must not later switch back to it
    const prev = this.known()[account]?.signPublic
    const all = this.deps.repo.getSetting<Record<string, string[]>>(RECOVERY_REVOKED_KEY, {})
    const list = (all[account] ?? []).filter((x) => x !== identity.signPublic)
    if (prev && prev !== identity.signPublic && !list.includes(prev)) list.push(prev)
    this.deps.repo.setSetting(RECOVERY_REVOKED_KEY, { ...all, [account]: list.slice(-20) })
    this.deps.repo.setSetting(KNOWN_KEYS, { ...this.known(), [account]: { signPublic: identity.signPublic, boxPublic: identity.boxPublic } })
  }

  /** Remember as confirmed – exactly the identity whose code was shown */
  private markVerified(account: string, identity: { identity: string; signPublic: string; boxPublic: string }): void {
    this.deps.repo.setSetting(VERIFIED_KEY, { ...this.engine.verified(), [account]: { identity: identity.identity, signPublic: identity.signPublic } })
    this.deps.repo.setSetting(KNOWN_KEYS, { ...this.known(), [account]: { signPublic: identity.signPublic, boxPublic: identity.boxPublic } })
    for (const f of this.verifiedListeners) f(account)
  }

  /** Reports every confirmed security code (e.g. so that waiting org members get their keys right away) */
  onVerified(f: (account: string) => void): void {
    this.verifiedListeners.push(f)
  }

  async members(spaceId: string): Promise<MemberWire[]> {
    const list = await this.engine.http().req<MemberWire[]>('GET', `/v1/spaces/${encodeURIComponent(spaceId)}/members`)
    for (const m of list) await this.remember(m.account, m.identity)
    return list
  }

  private async rowFor(projectId: string): Promise<{ row: ObjectRow; spaceKind: string; role: SpaceRole; keyVersion: number; org: string | null }> {
    const row = this.engine.objectRow(projectId)
    if (!row || !row.active) throw new Error(t('This project is not being synced'))
    let sp = this.engine.space(row.space_id)
    if (!sp) sp = (await this.engine.refreshSpaces()).find((x) => x.id === row.space_id) ?? null
    if (!sp) throw new Error(t('No longer have access to this project'))
    return { row, spaceKind: sp.kind, role: sp.role, keyVersion: sp.keyVersion, org: sp.org ?? null }
  }

  // ---------- Reading ----------

  async get(projectId: string): Promise<ProjectShare> {
    // "Local only" or not set up: no network, simply local
    if (!this.ready()) return localShare(projectId)
    const row = this.engine.objectRow(projectId)
    if (!row || !row.active) return localShare(projectId)
    const r = await this.rowFor(projectId).catch(() => null)
    if (!r) return localShare(projectId)
    const me = await this.engine.me()
    const links = this.links ? await this.links.listFor(row.object_id).catch(() => []) : []
    const scope = scopeOf(r.spaceKind)
    if (scope === 'private') {
      const self: ShareMember = { account: me.account, email: me.email, role: 'owner', safetyCode: null, verified: true, awaitingKey: false, self: true }
      return { projectId, scope, orgId: null, myRole: 'owner', members: [self], links, rotationDue: false }
    }
    const list = await this.members(r.row.space_id)
    const members: ShareMember[] = []
    for (const m of list) {
      // The organization's emergency access is technically a member, but not a person: do not show (and do not make removable)
      if (m.account.startsWith('org-recovery:')) continue
      const self = m.account === me.account
      const sign = m.identity?.signPublic ?? null
      members.push({
        account: m.account,
        email: m.email,
        role: m.role,
        safetyCode: !self && m.identity ? await this.safety(m.identity) : null,
        verified: self || this.isVerified(m.account, sign),
        awaitingKey: !self && (!m.grant || m.keyVersion < r.keyVersion),
        self
      })
    }
    return { projectId, scope, orgId: r.org, myRole: r.role, members, links, rotationDue: list.some((m) => m.rotationDue) }
  }

  // ---------- Permissions per artifact ----------

  /** Permissions on a doc/design/whiteboard (contract: wire-share.ts, section "Permissions per artifact") */
  async artifactRights(projectId: string, artifact: ArtifactKey): Promise<ArtifactRights> {
    checkArtifactKey(artifact)
    const share = await this.get(projectId)
    const base: ArtifactRights = { projectId, artifact, shared: false, canManage: false, myRole: share.myRole, mine: null, everyone: null, members: [] }
    if (share.scope !== 'shared' && share.scope !== 'org') return base
    const row = this.engine.objectRow(projectId)!
    const rights = await this.engine.fetchRights(row.object_id)
    const tag = await this.engine.tagFor(row.object_id, artifact)
    const at = rights.filter((r) => r.tag === tag)
    const roleOf = (account: string): ArtifactRole | null => at.find((r) => r.account === account)?.role ?? null
    const exempt = (role: ShareRole) => role === 'owner' || role === 'admin' || !canWriteRole(role)
    const sp = this.engine.space(row.space_id)
    return {
      ...base,
      shared: true,
      canManage: canManage(share.myRole),
      mine: this.engine.restrictionFor(row.object_id, sp?.role, tag),
      everyone: roleOf('*'),
      members: share.members.map((m) => ({ account: m.account, email: m.email, role: m.role, restricted: roleOf(m.account), exempt: exempt(m.role), self: m.self }))
    }
  }

  async setArtifactRight(projectId: string, artifact: ArtifactKey, account: string, role: ArtifactRole | null): Promise<ArtifactRights> {
    checkArtifactKey(artifact)
    if (role !== null && role !== 'viewer' && role !== 'commenter') throw new Error(t('Unknown role'))
    const { row } = await this.rowFor(projectId)
    // Live pages: the store (store:/storeadmin:) has its own tags – the restriction applies there just the same, otherwise
    // someone with "Read only"/"Comment only" would keep writing into the page's store (the server cannot link the tags)
    const id = artifact.slice(artifact.indexOf(':') + 1)
    const keys: DocKey[] = artifact.startsWith('design:') ? [artifact, `store:${id}`, `storeadmin:${id}`] : [artifact]
    for (const k of keys) {
      const tag = await this.engine.tagFor(row.object_id, k)
      await this.engine.http().req('PUT', `/v1/objects/${encodeURIComponent(row.object_id)}/rights`, { tag, account, role })
    }
    this.deps.emit()
    return this.artifactRights(projectId, artifact)
  }

  /** Without network: restriction as of the last sync */
  artifactAccess(projectId: string, artifact: ArtifactKey): { restricted: ArtifactRole | null } {
    checkArtifactKey(artifact)
    return { restricted: this.engine.lockedDocs(projectId).get(artifact) ?? null }
  }

  async lookup(email: string): Promise<{ email: string; safetyCode: string } | null> {
    const found = await this.lookupAccount(email)
    if (!found) return null
    return { email: found.email, safetyCode: await this.safety(found.identity) }
  }

  private async lookupAccount(email: string): Promise<AccountLookup | null> {
    const e = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error(t('Please enter a valid email address'))
    let a: AccountLookup
    try {
      a = await this.engine.http().req<AccountLookup>('GET', `/v1/accounts/lookup?email=${encodeURIComponent(e)}`)
    } catch (x) {
      if (x instanceof SyncHttpError && x.status === 404) return null
      throw x
    }
    if (!(await this.remember(a.account, a.identity))) throw new Error(t('The server returned a key that doesn\'t match the person'))
    return a
  }

  // ---------- Changing ----------

  /** Share the space key with a person (signed); checks confirmed keys for changes */
  async grant(spaceId: string, account: string, role: SpaceRole, identity: { id: string; boxPublic: string; signPublic: string }): Promise<void> {
    const kn = this.known()[account]
    if (keyChanged(this.engine.verified(), account, identity.signPublic) || (kn && (kn.signPublic !== identity.signPublic || kn.boxPublic !== identity.boxPublic))) {
      throw new Error(t('This person\'s key has changed – please compare the safety code again'))
    }
    this.rememberKnown(account, identity)
    const me = await this.engine.me()
    const key = await this.engine.spaceKey(spaceId)
    const keyVersion = this.engine.spaceVersion(spaceId)
    const sealedKey = await sealForPerson(unb64(identity.boxPublic), key)
    const g = await signGrant(me.identity, { space: spaceId, account, role, keyVersion, sealedKey })
    await this.engine.http().req('POST', `/v1/spaces/${encodeURIComponent(spaceId)}/members`, g)
  }

  /** Create a new space (creator = owner); the key is remembered here and shared signed to the own account */
  async createSpace(kind: 'shared', name: string): Promise<string> {
    const me = await this.engine.me()
    const id = newSpaceId()
    const key = await newKey()
    const sealedKey = await sealForPerson(me.identity.boxPublic, key)
    const meta = await sealJson(key, { name }, `${id}/meta`)
    await this.engine.http().req('POST', '/v1/spaces', { id, kind, sealedKey, meta })
    await this.adoptOwnSpace(id, key, sealedKey)
    return id
  }

  /** Take over a space created by ourselves: remember the key, own signed grant (for the other own devices) */
  async adoptOwnSpace(id: string, key: Uint8Array, sealedKey: string): Promise<void> {
    const me = await this.engine.me()
    this.engine.rememberSpaceKey(id, 1, key)
    await this.engine.refreshSpaces()
    const v = this.engine.spaceVersion(id)
    if (v !== 1) this.engine.rememberSpaceKey(id, v, key)
    const g = await signGrant(me.identity, { space: id, account: me.account, role: this.engine.space(id)?.role ?? 'owner', keyVersion: v, sealedKey })
    await this.engine
      .http()
      .req('POST', `/v1/spaces/${encodeURIComponent(id)}/members`, g)
      .catch((e) => console.warn('[share] own grant not saved:', e instanceof Error ? e.message : e))
  }

  /** Move an object into another space; the content key is rewrapped (content stays readable) */
  async moveObject(row: ObjectRow, target: string): Promise<void> {
    if (row.space_id === target) return
    const fromPrivate = row.space_id === (await this.engine.privateSpaceId())
    // From the private space: everything written so far comes from me – mark it as mine before moving
    if (fromPrivate) {
      const me = await this.engine.me()
      stampAuthors(this.deps.repo, row.local_id, { account: me.account, email: me.email })
    }
    // Copies: dropContentKeys below wipes the keys in the engine's cache
    const all = new Map([...(await this.engine.contentKeys(row))].map(([v, k]) => [v, k.slice()] as const))
    const key = (await this.engine.currentContentKey(row)).key.slice()
    const tv = this.engine.spaceVersion(target)
    const prev: Record<number, Uint8Array> = {}
    for (const [v, k] of all) if (v !== tv) prev[v] = k
    const wrappedKey = await wrapContentKey(await this.engine.spaceKey(target), row.object_id, { key, prev })
    // From the private space the server deletes the private versions (with local paths and command lines); the state
    // goes out anew in the shared version. Mark it already before the request: if the response gets lost, the log
    // on the server is empty anyway. If moving fails, the entries just go twice into the private space.
    if (fromPrivate) this.engine.resendAll(row.object_id)
    await this.engine.http().req('POST', `/v1/objects/${encodeURIComponent(row.object_id)}/move`, { space: target, wrappedKey, keyVersion: tv, ...(fromPrivate ? { purgeHistory: true } : {}) })
    this.engine.moveObjectRow(row.object_id, target, wrappedKey)
    this.engine.dropContentKeys(row.object_id)
    this.engine.setContentKey(row.object_id, tv, key, prev)
    await this.engine.refreshSpaces()
  }

  /** confirmedCode: the security code the person just compared – must match the identity delivered now */
  async add(projectId: string, email: string, role: ShareRole, confirmedCode?: string): Promise<ProjectShare> {
    const me = await this.engine.me()
    const target = await this.lookupAccount(email)
    if (!target) throw new Error(t('There is no account with a set-up key at this address'))
    if (target.account === me.account) throw new Error(t('You can\'t share with yourself – your own devices sync anyway'))
    if (confirmedCode !== undefined) {
      if ((await this.safety(target.identity)) !== confirmedCode) {
        throw new Error(t('The server now returns a different key than when you compared – not shared'))
      }
      this.markVerified(target.account, { identity: target.identity.id, signPublic: target.identity.signPublic, boxPublic: target.identity.boxPublic })
    }
    // Have it synced first (own pass), then rebuild one after another with the sync
    await this.engine.ensureObject(projectId)
    await this.engine.run(async () => {
      let row = this.engine.objectRow(projectId)!
      let sp = this.engine.space(row.space_id) ?? (await this.engine.refreshSpaces()).find((x) => x.id === row.space_id)
      if (!sp) throw new Error(t('No longer have access to this project'))
      if (role === 'guest' && sp.kind !== 'private' && sp.kind !== 'shared') throw new Error(t('Guests are only possible in individually shared projects – move projects out of an organization or team first'))
      if (sp.kind === 'private') {
        const name = (this.deps.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(projectId) as { name: string } | undefined)?.name ?? ''
        const spaceId = await this.createSpace('shared', name)
        await this.moveObject(row, spaceId)
        row = this.engine.objectRow(projectId)!
        sp = this.engine.space(spaceId)!
      }
      if (!canManage(sp.role)) throw new Error(t('Only owners and admins can add people'))
      if (sp.org) await this.checkOrgPolicy(sp.org, target.account, target.identity.signPublic)
      await this.grant(row.space_id, target.account, role, target.identity)
    })
    this.deps.emit()
    return this.get(projectId)
  }

  /** The organization's policies: sharing externally, security code before sharing */
  private async checkOrgPolicy(orgId: string, account: string, signPublic: string): Promise<void> {
    const d = await this.engine.http().req<{ policies: { requireSafetyCode: boolean; allowExternalSharing: boolean }; members: { account: string }[] }>(
      'GET', `/v1/orgs/${encodeURIComponent(orgId)}`
    )
    if (!d.policies.allowExternalSharing && !d.members.some((m) => m.account === account)) throw new Error(t('The organization doesn\'t allow sharing with people outside it'))
    // The server's rule OR this device's (default on): the server cannot weaken it
    const local = this.deps.repo.getSetting<Record<string, boolean>>(LOCAL_CODE_POLICY, {})[orgId] ?? true
    if ((d.policies.requireSafetyCode || local) && !this.isVerified(account, signPublic)) throw new Error(t('The organization requires comparing the safety code first'))
  }

  async setRole(projectId: string, account: string, role: ShareRole): Promise<ProjectShare> {
    await this.engine.run(async () => {
      const r = await this.rowFor(projectId)
      if (!canManage(r.role)) throw new Error(t('Only owners and admins can change roles'))
      if (role === 'guest' && r.spaceKind !== 'shared') throw new Error(t('Guests are only possible in individually shared projects – move projects out of an organization or team first'))
      const m = (await this.members(r.row.space_id)).find((x) => x.account === account)
      if (!m) throw new Error(t('This person is not a member'))
      if (!m.identity) throw new Error(t('This person doesn\'t have a key yet'))
      await this.grant(r.row.space_id, account, role, m.identity)
    })
    this.deps.emit()
    return this.get(projectId)
  }

  async remove(projectId: string, account: string): Promise<ProjectShare> {
    const me = await this.engine.me()
    if (account === me.account) throw new Error(t('To leave, please use “Leave”'))
    await this.engine.run(async () => {
      const r = await this.rowFor(projectId)
      if (!canManage(r.role)) throw new Error(t('Only owners and admins can remove people'))
      await this.engine.http().req('DELETE', `/v1/spaces/${encodeURIComponent(r.row.space_id)}/members/${encodeURIComponent(account)}`)
      // Change the key right away; if it fails, maintenance catches up on it (rotationDue)
      await this.rotate(r.row.space_id).catch((e) => {
        this.dirty = true
        console.warn('[share] Key rotation postponed:', e instanceof Error ? e.message : e)
      })
    })
    this.deps.emit()
    return this.get(projectId)
  }

  /** shownCode: the shown and compared code – only if it matches the known identity is it considered confirmed */
  async verify(account: string, shownCode: string): Promise<boolean> {
    const s = this.seen.get(account)
    if (!s) throw new Error(t('This person isn\'t known here yet – please reload the list'))
    if ((await this.safety(s)) !== shownCode) throw new Error(t('This person\'s key has changed in the meantime – please reload and compare again'))
    this.markVerified(account, s)
    this.deps.emit()
    return true
  }

  async leave(projectId: string): Promise<boolean> {
    const me = await this.engine.me()
    await this.engine.run(async () => {
      const r = await this.rowFor(projectId)
      if (r.spaceKind === 'private') throw new Error(t('This project is not shared'))
      if (r.spaceKind !== 'shared') throw new Error(t('You leave an organization\'s projects through the organization'))
      if (r.role === 'owner') {
        const owners = (await this.members(r.row.space_id)).filter((m) => m.role === 'owner')
        if (owners.length <= 1) throw new Error(t('As the only owner, please make someone else an owner first'))
      }
      await this.engine.http().req('DELETE', `/v1/spaces/${encodeURIComponent(r.row.space_id)}/members/${encodeURIComponent(me.account)}`)
      // Local copy stays; no longer sync
      for (const o of this.engine.objectRowsIn(r.row.space_id)) this.engine.forgetObject(o.object_id)
      await this.engine.refreshSpaces()
    })
    this.deps.emit()
    return true
  }

  async withMe(): Promise<SharedWithMe[]> {
    if (!this.ready()) return []
    const me = await this.engine.me()
    const spaces = await this.engine.refreshSpaces()
    const out: SharedWithMe[] = []
    for (const sp of spaces) {
      if (sp.kind === 'private' || !sp.grant || sp.grant.grantedBy === me.identityId) continue
      const rows = this.engine.objectRowsIn(sp.id).filter((r) => r.active)
      if (!rows.length) continue
      const sign = sp.grant.grantedBySign
      const from = (await this.members(sp.id).catch(() => [] as MemberWire[])).find((m) => m.identity?.signPublic === sign)
      for (const r of rows) {
        const p = this.deps.repo.db.prepare('SELECT name FROM projects WHERE id = ?').get(r.local_id) as { name: string } | undefined
        if (!p) continue
        // Individually shared piece: under its own name; an emptied wrapper shows nothing
        const piece = hullRow(this.deps.repo, r.local_id)
        if (!piece && isHull(this.deps.repo, r.local_id)) continue
        out.push({
          projectId: r.local_id,
          name: piece?.title ?? p.name,
          piece: piece ? { kind: piece.kind, itemId: piece.item_id } : null,
          from: { email: from?.email ?? '', safetyCode: from?.identity ? await this.safety(from.identity) : '', verified: !!from && this.isVerified(from.account, sign) },
          role: sp.role,
          orgId: sp.org ?? null,
          since: r.created_at,
          // After a key change the new key is missing until a device of the person shares it
          waiting: sp.grant.keyVersion < sp.keyVersion ? { by: from?.email ?? null, reason: 'online', safetyCode: null } : null
        })
      }
    }
    return out
  }

  // ---------- Key change ----------

  /**
   * New space key for all remaining members, new content keys for all objects (with the
   * previous ones as predecessors). Only owner/admin. Whoever was removed does not get the new key.
   */
  async rotate(spaceId: string): Promise<void> {
    const me = await this.engine.me()
    const sp = this.engine.space(spaceId) ?? (await this.engine.refreshSpaces()).find((x) => x.id === spaceId)
    if (!sp || sp.kind === 'private') throw new Error(t('Unknown space'))
    if (!canManage(sp.role)) throw new Error(t('Only owners and admins can rotate keys'))
    const verified = this.engine.verified()
    const list = await this.members(spaceId)
    const members = []
    for (const m of list) {
      if (!m.identity) throw new Error(t("{name} doesn't have a key yet", { name: m.email || m.account }))
      if (!(await this.remember(m.account, m.identity))) throw new Error(t('The server returned a key that doesn\'t match the person'))
      if (keyChanged(verified, m.account, m.identity.signPublic)) throw new Error(t("{name}'s key has changed – please compare the safety code again", { name: m.email }))
      // Only to keys this device knows (shared by ourselves or confirmed): otherwise the server could slip in a person
      const kn = m.account === me.account ? null : this.known()[m.account]
      if (m.account !== me.account && (!kn || kn.signPublic !== m.identity.signPublic || kn.boxPublic !== m.identity.boxPublic)) {
        throw new Error(m.email
          ? t('{name} is not confirmed on this device – compare the safety code first, then the key will rotate', { name: m.email })
          : t('A member is not confirmed on this device – compare the safety code first, then the key will rotate'))
      }
      members.push({ account: m.account, role: m.role, boxPublic: m.identity.boxPublic })
    }
    if (!members.some((m) => m.account === me.account)) throw new Error(t('No longer a member of this space'))
    const rows = this.engine.objectRowsIn(spaceId)
    const objects = []
    for (const r of rows) objects.push({ id: r.object_id, keys: Object.fromEntries(await this.engine.contentKeys(r)) as Record<number, Uint8Array> })
    const built = await buildRotation(me.identity, spaceId, sp.keyVersion, members, objects)
    await this.engine.http().req('POST', `/v1/spaces/${encodeURIComponent(spaceId)}/rotate`, built.rotation)
    const v = built.rotation.keyVersion
    this.engine.rememberSpaceKey(spaceId, v, built.spaceKey)
    for (const o of built.rotation.objects) {
      const prev = objects.find((x) => x.id === o.id)?.keys ?? {}
      this.engine.moveObjectRow(o.id, spaceId, o.wrappedKey)
      this.engine.dropContentKeys(o.id)
      this.engine.setContentKey(o.id, v, built.contentKeys.get(o.id)!, prev)
    }
    await this.engine.refreshSpaces()
  }

  /** After the sync: due key changes in spaces this device may manage */
  async maintain(force = false): Promise<void> {
    if (!this.ready()) return
    if (!force && !this.dirty && Date.now() - this.lastMaintain < MAINTAIN_EVERY_MS) return
    this.lastMaintain = Date.now()
    this.dirty = false
    let changed = false
    for (const sp of this.engine.spaceList()) {
      if (sp.kind === 'private' || !canManage(sp.role)) continue
      const list = await this.members(sp.id).catch(() => [] as MemberWire[])
      if (!list.some((m) => m.rotationDue)) continue
      await this.engine.run(() => this.rotate(sp.id))
      changed = true
    }
    if (changed) this.deps.emit()
  }
}
