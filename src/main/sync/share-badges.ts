// Share icons for the project lists: a list project → kind of share for all synced projects.
// One call for the whole UI (not per row): spaces at most every 30 s anew, members cached per space
// as long as key version and member count do not change (refreshed after 5 min at the latest).
import type { MemberWire } from '@protocol'
import type { ShareBadge } from '@shared/api/share'
import type { SpaceView } from './engine'

/** At most this many names go to the UI (the tooltip spells out two to three) */
const MAX_NAMES = 4
const SPACES_TTL_MS = 30_000
const MEMBERS_TTL_MS = 5 * 60_000

export interface BadgeSpace {
  space: Pick<SpaceView, 'id' | 'kind'> & Partial<Pick<SpaceView, 'grant' | 'memberCount' | 'org'>>
  /** Local project IDs in this space (only actively synced ones) */
  projectIds: string[]
  /** Members (null = not readable, e.g. as a guest) */
  members: MemberWire[] | null
}

/** Pure mapping, without network – tested in tests/share-badge.test.ts */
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
      // I share: without other people (nobody added yet) no icon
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

/** Cache over buildBadges; forget() after own changes to sharing */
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
