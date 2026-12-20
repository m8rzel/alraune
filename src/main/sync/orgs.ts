// Organisationen (Phase 4): eigener Bereich je Organisation, Teams als eigene Bereiche, Einladungen, Rollen,
// automatische Schlüssel-Freigabe an wartende Mitglieder (von Admin-Geräten), Entfernen mit Schlüsselwechsel und
// Notfall-Zugang (eigene Identität der Organisation, 24 Wörter). Namen sind verschlossen, der Server sieht sie nicht.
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

/** Rolle in der Organisation → Rolle in ihren Bereichen */
export function spaceRoleFor(role: OrgRole): SpaceRole {
  return role === 'owner' ? 'owner' : role === 'admin' ? 'admin' : 'editor'
}

/** Wer einem wartenden Mitglied die Schlüssel freigeben kann: zuerst Eigentümer, dann Admins – nur mit Schlüssel-Identität */
export function approverOf<M extends { role: OrgRole; identity: unknown; awaitingKeys: boolean }>(members: M[]): M | null {
  const ready = members.filter((m) => !!m.identity && !m.awaitingKeys)
  return ready.find((m) => m.role === 'owner') ?? ready.find((m) => m.role === 'admin') ?? null
}

const orgMetaAad = (orgId: string): string => `${orgId}/meta`
const spaceMetaAad = (spaceId: string): string => `${spaceId}/meta`
const LOCKED_NAME = 'Organisation (wartet auf Schlüssel)'
const recoveryAccountOf = (orgId: string): string => `org-recovery:${orgId}`

/** Fehler rund um die Signatur des Besitzers über die Notfall-Identität (Oberfläche zeigt den Text) */
export const RECOVERY_UNSIGNED = 'Der Notfall-Zugang ist nicht vom Besitzer signiert – dieses Gerät gibt ihm keine Schlüssel. Bitte den Besitzer, ihn neu einzurichten.'
export const RECOVERY_BAD_SIG = 'Der Server liefert eine Notfall-Identität ohne gültige Signatur des Besitzers – abgelehnt, dieses Gerät gibt ihr keine Schlüssel.'
export const RECOVERY_REVOKED = 'Der Server liefert eine Notfall-Identität, die inzwischen ersetzt wurde – abgelehnt, dieses Gerät gibt ihr keine Schlüssel.'
export const RECOVERY_UNTRUSTED = 'Die Notfall-Identität ist von einem Schlüssel signiert, der hier nicht als Besitzer bestätigt ist – erst den Sicherheitscode des Besitzers vergleichen.'

/** Wörter der Kontrolle prüfen (wie SyncEngine.confirmKey) */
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
    // Code bestätigt: wer nur darauf gewartet hat, bekommt die Schlüssel jetzt – nicht erst bei der nächsten Wartung (bis zu 1 Minute)
    share.onVerified(() => {
      this.dirty = true
      void this.maintain().catch((e) => console.warn('[orgs] Freigabe nach Code-Bestätigung fehlgeschlagen:', e instanceof Error ? e.message : e))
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
    return { id: o.id, name: name ?? LOCKED_NAME, role: o.role, tier: o.tier, memberCount: this.engine.space(o.space)?.memberCount ?? 0, locked: name === null }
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
   * Richtlinie „Erlaubte Harnesses“ für dieses Gerät zwischenspeichern (gilt auch offline und gleich nach dem Start):
   * Organisation → erlaubte Liste, Projekt → Organisation (aus den abgeglichenen Bereichen der Organisationen und Teams).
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
      // Identität prüfen (Kennung passt zum Schlüssel) und für „Code stimmt“ merken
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
    // Admins geben der Notfall-Identität Schlüssel – vorher muss sie hier als vom Besitzer signiert gelten
    let recoveryProblem: string | null = null
    if (d.hasRecovery && d.role !== 'member') recoveryProblem = await this.trustedRecovery(d).then(() => null, (e: unknown) => (e instanceof Error ? e.message : String(e)))
    return { ...this.summary(d, name), memberCount: d.members.length, members, teams, invites: d.invites.map((i) => ({ id: i.id, email: i.email, role: i.role, createdAt: i.createdAt, expiresAt: i.expiresAt })), policies: { ...d.policies, allowedHarnesses: normalizeAllowed(d.policies.allowedHarnesses), artifactConnectors: normalizeArtifactPolicy(d.policies.artifactConnectors) }, hasRecovery: d.hasRecovery, recoveryProblem, seats: d.seats, projects }
  }

  async create(name: string): Promise<OrgSummary> {
    const n = name.trim()
    if (!n) throw new Error('Bitte einen Namen eintragen')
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
    if (!n) throw new Error('Bitte einen Namen eintragen')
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
   * Sicherheitscode vor der Freigabe: gilt, wenn der Server es meldet ODER dieses Gerät es so kennt (Standard: ja).
   * Ein Wert vom Server kann die Regel nur verschärfen, nie abschwächen.
   */
  private requireCode(orgId: string, server: OrgPolicies): boolean {
    return server.requireSafetyCode || (this.localCodePolicy()[orgId] ?? true)
  }

  async setPolicies(orgId: string, p: AppOrgPolicies): Promise<OrgDetail> {
    let allowedHarnesses: string[] | null = normalizeAllowed(p.allowedHarnesses)
    if (allowedHarnesses && allowedHarnesses.length === 0) throw new Error('Mindestens eine Harness muss erlaubt bleiben')
    // Kennungen, die diese App-Version nicht kennt (neuere Harnesses), bleiben erhalten statt still zu verschwinden
    if (allowedHarnesses) {
      const raw = (await this.detailWire(orgId)).policies.allowedHarnesses ?? []
      const known = new Set<string>(HARNESS_IDS)
      allowedHarnesses = [...allowedHarnesses, ...raw.filter((h) => !known.has(h))]
    }
    const artifactConnectors = parseLivePolicy(p.artifactConnectors)
    if (!artifactConnectors) throw new Error('Ungültige Angabe zu den Connectors in Live-Seiten (Hosts wie mcp.example.com oder *.example.com)')
    const policies = { requireSafetyCode: !!p.requireSafetyCode, allowLinks: !!p.allowLinks, allowExternalSharing: !!p.allowExternalSharing, allowedHarnesses, artifactConnectors }
    try {
      await this.api().req('PATCH', `/v1/orgs/${encodeURIComponent(orgId)}`, { policies })
    } catch (e) {
      // Server ohne die Stufe „ohne Nachfrage“ (älter als die App): verständlich melden statt seiner Fehlermeldung
      if (artifactConnectors.mode === 'auto' && e instanceof SyncHttpError && e.status === 400)
        throw new Error('Der Server kennt „Lesen und ändern ohne Nachfrage“ noch nicht – bitte nach dem nächsten Server-Update erneut wählen')
      throw e
    }
    await this.list().catch(() => undefined)
    this.repo.setSetting(LOCAL_CODE_POLICY, { ...this.localCodePolicy(), [orgId]: policies.requireSafetyCode })
    this.emit()
    return this.get(orgId)
  }

  async invite(orgId: string, email: string, role: OrgRole): Promise<OrgDetail> {
    const e = email.trim()
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error('Bitte eine gültige E-Mail-Adresse eintragen')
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
    // Name ist mit dem Schlüssel der Organisation verschlossen – den gibt es erst nach dem Annehmen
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
    // Rolle im Bereich der Organisation nachziehen (Admins brauchen dort admin, um Schlüssel zu wechseln)
    const d = await this.detailWire(orgId)
    const m = d.members.find((x) => x.account === account)
    const codeOk = !!m?.identity && (!this.requireCode(orgId, d.policies) || this.engine.verified()[account]?.signPublic === m.identity.signPublic)
    if (m?.identity && codeOk && !m.awaitingKeys && canManage(this.engine.space(d.space)?.role)) {
      await this.share.grant(d.space, account, spaceRoleFor(role), m.identity).catch((e) => console.warn('[orgs] Rolle im Bereich nicht nachgezogen:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /** Mitglied entfernen (der Server nimmt es aus allen Team- und Org-Bereichen); danach Schlüsselwechsel */
  async removeMember(orgId: string, account: string): Promise<OrgDetail> {
    const d = await this.detailWire(orgId)
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(account)}`)
    await this.engine.refreshSpaces()
    for (const sid of [d.space, ...d.teams.map((t) => t.space)]) {
      if (!canManage(this.engine.space(sid)?.role)) continue
      await this.engine.run(() => this.share.rotate(sid)).catch((e) => console.warn('[orgs] Schlüsselwechsel verschoben:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /**
   * Organisationen, denen ich beigetreten bin, deren Schlüssel aber noch fehlt. Freigeben kann ein Admin-Gerät –
   * standardmäßig erst, wenn dort mein Sicherheitscode bestätigt ist (requireCode gilt am Admin-Gerät, auch lokal).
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
    if (d.role === 'owner' && d.members.filter((m) => m.role === 'owner').length <= 1) throw new Error('Als einziger Besitzer bitte erst jemand anderem die Rolle Besitzer geben')
    await this.api().req('DELETE', `/v1/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(me.account)}`)
    // Projekte bleiben lokal als Kopie
    for (const sid of [d.space, ...d.teams.map((t) => t.space)]) for (const r of this.engine.objectRowsIn(sid)) this.engine.forgetObject(r.object_id)
    await this.engine.refreshSpaces()
    this.emit()
    return true
  }

  async createTeam(orgId: string, name: string): Promise<OrgDetail> {
    const n = name.trim()
    if (!n) throw new Error('Bitte einen Namen eintragen')
    const me = await this.engine.me()
    const id = newSpaceId()
    const key = await newKey()
    const sealedKey = await sealForPerson(me.identity.boxPublic, key)
    const meta = await sealJson(key, { name: n }, spaceMetaAad(id))
    await this.api().req('POST', `/v1/orgs/${encodeURIComponent(orgId)}/teams`, { space: { id, sealedKey, meta } })
    await this.share.adoptOwnSpace(id, key, sealedKey)
    // Notfall-Zugang ist Mitglied aller Bereiche der Organisation
    await this.grantRecovery(orgId, [id]).catch((e) => console.warn('[orgs] Notfall-Zugang nicht ins Team aufgenommen:', e instanceof Error ? e.message : e))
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
    if (!d.teams.some((t) => t.space === teamId)) throw new Error('Team nicht gefunden')
    const m = d.members.find((x) => x.account === account)
    if (!m) throw new Error('Nur Mitglieder der Organisation können in ein Team')
    if (on) {
      if (!m.identity) throw new Error('Diese Person hat noch keinen Schlüssel')
      if (this.requireCode(orgId, d.policies) && this.engine.verified()[account]?.signPublic !== m.identity.signPublic) {
        throw new Error('Die Organisation verlangt, vorher den Sicherheitscode zu vergleichen')
      }
      await this.share.grant(teamId, account, spaceRoleFor(m.role), m.identity)
    } else {
      await this.api().req('DELETE', `/v1/spaces/${encodeURIComponent(teamId)}/members/${encodeURIComponent(account)}`)
      await this.engine.run(() => this.share.rotate(teamId)).catch((e) => console.warn('[orgs] Schlüsselwechsel verschoben:', e instanceof Error ? e.message : e))
    }
    this.emit()
    return this.get(orgId)
  }

  /** Projekt in die Organisation (optional ein Team) verschieben; orgId null = zurück in den privaten Bereich */
  async moveProject(projectId: string, orgId: string | null, teamId: string | null): Promise<ProjectShare> {
    let target: string
    if (orgId === null) target = await this.engine.privateSpaceId()
    else {
      const d = await this.detailWire(orgId)
      if (teamId && !d.teams.some((t) => t.space === teamId)) throw new Error('Team nicht gefunden')
      target = teamId ?? d.space
    }
    await this.engine.ensureObject(projectId)
    await this.engine.run(async () => {
      await this.engine.refreshSpaces()
      const row = this.engine.objectRow(projectId)!
      const from = this.engine.space(row.space_id)
      if (from && from.kind !== 'private' && !canManage(from.role)) throw new Error('Nur Besitzer und Admins können das Projekt verschieben')
      if (!canManage(this.engine.space(target)?.role) && this.engine.space(target)?.kind !== 'private') throw new Error('Dafür fehlen in der Organisation die Rechte')
      await this.share.moveObject(row, target)
    })
    await this.list().catch(() => undefined)
    this.emit()
    return this.share.get(projectId)
  }

  // ---------- Notfall-Zugang ----------

  async createRecovery(orgId: string): Promise<{ words: string[] }> {
    const d = await this.detailWire(orgId)
    if (d.role !== 'owner') throw new Error('Nur Besitzer richten den Notfall-Zugang ein')
    this.cancelRecovery()
    const r = await createRecovery()
    this.recovery = { orgId, entropy: r.entropy, words: r.words, parts: null }
    return { words: r.words.split(' ') }
  }

  cancelRecovery(): void {
    if (this.recovery) wipe(this.recovery.entropy)
    this.recovery = null
  }

  /** Nur während des Einrichtens (für ein Kit) */
  recoveryWords(orgId: string): string[] | null {
    return this.recovery?.orgId === orgId ? this.recovery.words.split(' ') : null
  }

  /** Teil `index` (0–2) der aufgeteilten Wörter, nur während des Einrichtens (für ein Kit) */
  recoveryPart(orgId: string, index: number): RecoveryPart | null {
    return this.recovery?.orgId === orgId ? (this.recovery.parts?.[index] ?? null) : null
  }

  /** Während des Einrichtens: die Wörter in 3 Teile aufteilen (2 genügen), z. B. für drei Admins */
  async splitRecovery(orgId: string): Promise<{ parts: RecoveryPart[] }> {
    const r = this.recovery
    if (!r || r.orgId !== orgId) throw new Error('Bitte den Notfall-Zugang neu erzeugen')
    r.parts ??= await splitRecovery(r.entropy)
    return { parts: r.parts }
  }

  /** Kontrolle: ohne `part` gegen die 24 Wörter, sonst gegen die Wörter dieses Teils */
  async confirmRecovery(orgId: string, check: Record<number, string>, part?: number): Promise<OrgDetail> {
    const r = this.recovery
    if (!r || r.orgId !== orgId) throw new Error('Bitte den Notfall-Zugang neu erzeugen')
    const expected = part === undefined ? r.words.split(' ') : r.parts?.[part]?.words
    if (!expected) throw new Error('Diesen Teil gibt es nicht')
    if (!checkWords(expected, check)) throw new Error('Die Wörter stimmen nicht – bitte noch einmal vergleichen')
    const id = await deriveIdentity(r.entropy)
    try {
      const pub = { id: await identityId(id.signPublic), boxPublic: b64(id.boxPublic), signPublic: b64(id.signPublic) }
      // Mit der eigenen Identität signiert: andere Admin-Geräte prüfen damit, dass der Server keine fremde Identität unterschiebt
      const me = await this.engine.me()
      const endorsement = await endorseRecovery(me.identity, orgId, pub)
      await this.api().req('PUT', `/v1/orgs/${encodeURIComponent(orgId)}/recovery`, { identity: pub, endorsement })
      // Neu eingerichtet: die gerade abgeleitete Identität ersetzt eine früher hier gemerkte
      this.share.replaceRecoveryIdentity(recoveryAccountOf(orgId), pub)
      const d = await this.detailWire(orgId)
      await this.grantRecovery(orgId, [d.space, ...d.teams.map((t) => t.space)], pub)
    } finally {
      // Wörter und abgeleitete Schlüssel bleiben nirgends liegen – auch nicht, wenn ein Schritt scheitert
      wipe(r.entropy, id.boxSecret, id.signSecret)
      this.recovery = null
    }
    this.emit()
    return this.get(orgId)
  }

  /**
   * Aus mindestens 2 Teilen den Notfall-Zugang zusammensetzen und den Zugriff damit wieder übernehmen: Die Freigaben an
   * die Notfall-Identität öffnen, die Bereichs-Schlüssel an das eigene Konto neu versiegeln und signiert eintragen.
   * Gilt nur, wenn die abgeleitete Identität genau die hinterlegte ist (die Bibliothek prüft das Ergebnis selbst nicht).
   * Der Server sieht dabei nur versiegelte Schlüssel und Signaturen.
   */
  async restoreRecovery(orgId: string, parts: { tag: number; words: string }[]): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    return this.restoreWith(orgId, () => combineRecovery(parts), 'Die Teile passen nicht zum Notfall-Zugang dieser Organisation – andere Teile oder Kennziffern prüfen')
  }

  /** Wie restoreRecovery, aber mit den 24 Notfall-Wörtern am Stück (Notfall-Zugang ohne Aufteilen verwahrt) */
  async restoreRecoveryWords(orgId: string, words: string): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    return this.restoreWith(
      orgId,
      async () => {
        try {
          return recoveryToEntropy(words)
        } catch {
          throw new Error('Die Wörter passen nicht zusammen – bitte Tippfehler prüfen')
        }
      },
      'Diese Wörter gehören nicht zum Notfall-Zugang dieser Organisation – vielleicht ein älterer Stand oder die Wörter eines Teils?'
    )
  }

  private async restoreWith(orgId: string, entropyOf: () => Promise<Uint8Array>, mismatch: string): Promise<{ words: string[]; regained: { spaces: number; projects: number } }> {
    const d = await this.detailWire(orgId)
    const registered = d.recovery?.identity
    if (!d.hasRecovery || !registered) throw new Error('Für diese Organisation ist kein Notfall-Zugang eingerichtet')
    if (d.role === 'member') throw new Error('Den Notfall-Zugang nutzen nur Besitzer und Admins der Organisation')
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

  /** Zugriff mit der Notfall-Identität übernehmen (siehe restoreRecovery); liefert, wie viele Bereiche und Projekte wieder offen sind */
  private async regainAccess(d: OrgDetailWire, rec: Identity, recPub: PublicIdentityWire): Promise<{ spaces: number; projects: number }> {
    const me = await this.engine.me()
    const account = recoveryAccountOf(d.id)
    const path = `/v1/orgs/${encodeURIComponent(d.id)}/recovery`
    const proof = async () => {
      // Zeitpunkt nach der Uhr des Servers: der Nachweis gilt nur 5 Minuten – eine falsch gehende Geräte-Uhr ließe ihn sonst scheitern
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
      // Schon vorhandener Schlüssel dieser Version bleibt: eine untergeschobene Freigabe darf ihn nie ersetzen
      if (this.engine.hasSpaceKey(s.space, s.keyVersion)) {
        wipe(key)
        kept.push(s.space)
        continue
      }
      const sealedKey = await sealForPerson(me.identity.boxPublic, key)
      grants.push({ space: s.space, grant: await signGrant(me.identity, { space: s.space, account: me.account, role: spaceRoleFor(d.role), keyVersion: s.keyVersion, sealedKey }) })
      keys.push({ space: s.space, version: s.keyVersion, key })
    }
    if (!grants.length && !kept.length) throw new Error('Mit dem Notfall-Zugang ließ sich kein Bereich der Organisation öffnen – die Notfall-Identität hat dort noch keine Schlüssel')
    if (grants.length) await this.api().req('POST', `${path}/claim`, { ...(await proof()), grants })
    for (const k of keys) this.engine.rememberSpaceKey(k.space, k.version, k.key)
    // Selbst aus den Wörtern abgeleitet: ab jetzt auf diesem Gerät bekannt (Schlüsselwechsel, neue Teams)
    this.share.replaceRecoveryIdentity(account, recPub)
    await this.engine.refreshSpaces()
    await this.engine.syncNow().catch((e) => console.warn('[orgs] Abgleich nach dem Notfall-Zugang:', e instanceof Error ? e.message : e))
    this.dirty = true
    this.emit()
    const spaces = [...keys.map((k) => k.space), ...kept]
    const projects = spaces.reduce((n, sp) => n + this.engine.objectRowsIn(sp).filter((x) => x.local_kind === 'project').length, 0)
    return { spaces: spaces.length, projects }
  }

  /**
   * Notfall-Identität, wie der Server sie meldet – nur wenn dieses Gerät ihr trauen kann: schon hier bekannt (selbst
   * eingerichtet, aus den Wörtern abgeleitet oder früher geprüft) oder vom Besitzer signiert, dessen Schlüssel hier gilt
   * (Sicherheitscode bestätigt, selbst Schlüssel gegeben oder als Aussteller der Org-Schlüssel festgehalten). Sonst Fehler.
   */
  async trustedRecovery(d: OrgDetailWire): Promise<PublicIdentityWire> {
    const rec = d.recovery
    if (!d.hasRecovery || !rec) throw new Error('Für diese Organisation ist kein Notfall-Zugang eingerichtet')
    const account = recoveryAccountOf(d.id)
    if ((await identityId(unb64(rec.identity.signPublic)).catch(() => '')) !== rec.identity.id) throw new Error(RECOVERY_BAD_SIG)
    const kn = this.share.knownKey(account)
    if (kn && kn.signPublic === rec.identity.signPublic && kn.boxPublic === rec.identity.boxPublic) return rec.identity
    // Eine hier schon ersetzte Identität kommt nie zurück (alte Bestätigung des Besitzers aus einem Server-Stand von früher)
    if (this.share.recoveryRevoked(account).includes(rec.identity.signPublic)) throw new Error(RECOVERY_REVOKED)
    if (!rec.endorsement) throw new Error(RECOVERY_UNSIGNED)
    if (!(await verifyRecoveryEndorsement(rec.endorsement, d.id, rec.identity))) throw new Error(RECOVERY_BAD_SIG)
    const by = rec.endorsement.bySign
    const me = await this.engine.me()
    const self = b64(me.identity.signPublic) === by
    const owner = d.members.find((m) => m.role === 'owner' && m.identity?.signPublic === by && m.identity.id === rec.endorsement!.by)
    if (!self && !(owner && this.share.trustsSigner(owner.account, by, d.space))) throw new Error(RECOVERY_UNTRUSTED)
    this.share.replaceRecoveryIdentity(account, rec.identity)
    return rec.identity
  }

  /** Notfall-Identität als admin in Bereiche aufnehmen (Pseudo-Konto org-recovery:<org>) – nur eine geprüfte (trustedRecovery) */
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

  // ---------- Wartung (Admin-Geräte) ----------

  /** Wartenden Mitgliedern die Bereichs-Schlüssel geben (bei requireSafetyCode erst nach bestätigtem Code) */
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
      // Notfall-Identität prüfen und merken, damit Schlüsselwechsel sie einschließen können (Fehler zeigt die Oberfläche)
      if (d.hasRecovery) await this.trustedRecovery(d).catch(() => undefined)
      const verified = this.engine.verified()
      for (const m of d.members) {
        if (!m.awaitingKeys || !m.identity) continue
        if (this.requireCode(o.id, d.policies) && verified[m.account]?.signPublic !== m.identity.signPublic) continue
        try {
          await this.share.grant(d.space, m.account, spaceRoleFor(m.role), m.identity)
          changed = true
        } catch (e) {
          console.warn('[orgs] Freigabe an wartendes Mitglied fehlgeschlagen:', e instanceof Error ? e.message : e)
        }
      }
    }
    if (changed) this.emit()
  }
}
