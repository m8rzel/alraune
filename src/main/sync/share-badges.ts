// Teilen-Symbole für die Projektlisten: eine Liste Projekt → Art der Freigabe für alle abgeglichenen Projekte.
// Ein Aufruf für die ganze Oberfläche (nicht je Zeile): Bereiche höchstens alle 30 s neu, Mitglieder je Bereich
// zwischengespeichert, solange sich Schlüsselversion und Mitgliederzahl nicht ändern (spätestens nach 5 min neu).
import type { MemberWire } from '@protocol'
import type { ShareBadge } from '@shared/api/share'
import type { SpaceView } from './engine'

/** Höchstens so viele Namen gehen an die Oberfläche (der Tooltip schreibt zwei bis drei aus) */
const MAX_NAMES = 4
const SPACES_TTL_MS = 30_000
const MEMBERS_TTL_MS = 5 * 60_000

export interface BadgeSpace {
  space: Pick<SpaceView, 'id' | 'kind'> & Partial<Pick<SpaceView, 'grant' | 'memberCount' | 'org'>>
  /** Lokale Projekt-IDs in diesem Bereich (nur aktiv abgeglichene) */
  projectIds: string[]
  /** Mitglieder (null = nicht lesbar, z. B. als Gast) */
  members: MemberWire[] | null
}

/** Reine Zuordnung, ohne Netz – getestet in tests/share-badge.test.ts */
export function buildBadges(spaces: BadgeSpace[], me: { account: string; identityId: string }, orgNames: Record<string, string | null>): Record<string, ShareBadge> {
  const out: Record<string, ShareBadge> = {}
  for (const { space: sp, projectIds, members } of spaces) {
    if (!projectIds.length || sp.kind === 'private') continue
    const people = (members ?? []).filter((m) => !m.account.startsWith('org-recovery:') && m.account !== me.account)
    let badge: ShareBadge
    if (sp.kind === 'team' || sp.kind === 'org' || sp.org) {
      const count = members ? people.length : Math.max(0, (sp.memberCount ?? 0) - 1)
      badge = { kind: 'org', names: [], total: count, orgName: sp.org ? (orgNames[sp.org] ?? null) : null }
    } else if (sp.grant && sp.grant.grantedBy !== me.identityId) {
      const by = people.find((m) => m.identity?.signPublic === sp.grant!.grantedBySign) ?? null
      const others = people.filter((m) => m !== by)
      badge = { kind: 'from', names: others.slice(0, MAX_NAMES).map((m) => m.email), total: others.length, from: by?.email ?? null }
    } else {
      // Ich teile: ohne andere Personen (noch niemand aufgenommen) kein Symbol
      if (!people.length) continue
      badge = { kind: 'mine', names: people.slice(0, MAX_NAMES).map((m) => m.email), total: people.length }
    }
    for (const id of projectIds) out[id] = badge
  }
  return out
}

export interface BadgeSource {
  ready(): boolean
  spaceList(): SpaceView[]
  refreshSpaces(): Promise<SpaceView[]>
  projectIdsIn(spaceId: string): string[]
  members(spaceId: string): Promise<MemberWire[]>
  me(): Promise<{ account: string; identityId: string }>
  orgNames(): Promise<Record<string, string | null>>
}

/** Zwischenspeicher über buildBadges; forget() nach eigenen Änderungen am Teilen */
export class ShareBadges {
  private spacesAt = 0
  private members = new Map<string, { sig: string; at: number; list: MemberWire[] | null }>()
  private orgs: { at: number; names: Record<string, string | null> } | null = null

  constructor(private src: BadgeSource, private now: () => number = Date.now) {}

  forget(spaceId?: string): void {
    if (spaceId) this.members.delete(spaceId)
    else this.members.clear()
    this.spacesAt = 0
    this.orgs = null
  }

  async get(): Promise<Record<string, ShareBadge>> {
    if (!this.src.ready()) return {}
    let spaces = this.src.spaceList()
    if (!spaces.length || this.now() - this.spacesAt > SPACES_TTL_MS) {
      spaces = await this.src.refreshSpaces()
      this.spacesAt = this.now()
    }
    const me = await this.src.me()
    const relevant = spaces.filter((sp) => sp.kind !== 'private').map((sp) => ({ sp, ids: this.src.projectIdsIn(sp.id) })).filter((x) => x.ids.length)
    if (!relevant.length) return {}
    const input: BadgeSpace[] = []
    for (const { sp, ids } of relevant) {
      const sig = `${sp.keyVersion}:${sp.memberCount ?? ''}:${sp.role}`
      const hit = this.members.get(sp.id)
      let list: MemberWire[] | null
      if (hit && hit.sig === sig && this.now() - hit.at < MEMBERS_TTL_MS) list = hit.list
      else {
        list = await this.src.members(sp.id).catch(() => null)
        this.members.set(sp.id, { sig, at: this.now(), list })
      }
      input.push({ space: sp, projectIds: ids, members: list })
    }
    if (relevant.some((x) => x.sp.org) && (!this.orgs || this.now() - this.orgs.at > MEMBERS_TTL_MS))
      this.orgs = { at: this.now(), names: await this.src.orgNames().catch(() => ({})) }
    return buildBadges(input, me, this.orgs?.names ?? {})
  }
}
