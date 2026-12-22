// An organization's "Allowed harnesses" policy (OrgPolicies.allowedHarnesses). The server only stores and distributes
// it – runs happen on the devices. This app abides by it when starting a run (thread, coordinator) and
// in the harness selection. This is a rule for cooperative clients, not a lock: a modified app can
// bypass it, and the server cannot detect that (see docs/CRYPTO.md).
// Cache in the settings so the rule also applies offline and right after app start:
// organization → allowed harnesses, project → organization. Unknown = no restriction.
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import type { HarnessAvailability } from '../routing/router'
import { t } from '@shared/i18n'

export const HARNESS_POLICY_KEY = 'sync.harnessPolicy'

export interface HarnessPolicyCache {
  /** null = all allowed */
  orgs: Record<string, HarnessId[] | null>
  /** Project (local ID) → organization */
  projects: Record<string, string>
}

interface SettingsRepo {
  getSetting<T>(key: string, fallback: T): T
  setSetting(key: string, value: unknown): void
}

const EMPTY: HarnessPolicyCache = { orgs: {}, projects: {} }

/** List from the server → known harnesses. Unknown identifiers (newer app) are dropped; if nothing remains, nothing is allowed. */
export function normalizeAllowed(list: readonly string[] | null | undefined): HarnessId[] | null {
  if (!list) return null
  return HARNESS_IDS.filter((h) => list.includes(h))
}

export function readHarnessPolicy(repo: SettingsRepo): HarnessPolicyCache {
  const c = repo.getSetting<HarnessPolicyCache>(HARNESS_POLICY_KEY, EMPTY)
  return { orgs: c?.orgs ?? {}, projects: c?.projects ?? {} }
}

export function writeHarnessPolicy(repo: SettingsRepo, cache: HarnessPolicyCache): void {
  repo.setSetting(HARNESS_POLICY_KEY, cache)
}

/** Allowed harnesses for a project; null = no restriction (not an org project or all allowed) */
export function allowedHarnessesFor(repo: SettingsRepo, projectId: string): HarnessId[] | null {
  const c = readHarnessPolicy(repo)
  const org = c.projects[projectId]
  if (!org) return null
  return c.orgs[org] ?? null
}

/** Note on why a harness is blocked in this project – null if it may run */
export function harnessPolicyBlock(repo: SettingsRepo, projectId: string, harness: HarnessId): string | null {
  const allowed = allowedHarnessesFor(repo, projectId)
  if (!allowed || allowed.includes(harness)) return null
  const names = allowed.map((h) => HARNESS_LABELS[h]).join(', ')
  return names
    ? t('The organization only allows in this project: {names}', { names })
    : t('The organization allows none of the harnesses available here in this project')
}

/** Blocked harnesses of a project with reason (for the selection in the UI) */
export function blockedHarnesses(repo: SettingsRepo, projectId: string): Partial<Record<HarnessId, string>> {
  const out: Partial<Record<HarnessId, string>> = {}
  for (const h of HARNESS_IDS) {
    const why = harnessPolicyBlock(repo, projectId, h)
    if (why) out[h] = why
  }
  return out
}

/** Availability for routing: blocked harnesses count as unavailable (routing and fallback then pick an allowed one) */
export function applyHarnessPolicy(av: HarnessAvailability, repo: SettingsRepo, projectId: string | null | undefined): HarnessAvailability {
  if (!projectId) return av
  const allowed = allowedHarnessesFor(repo, projectId)
  if (!allowed) return av
  const out: HarnessAvailability = { ...av }
  for (const h of HARNESS_IDS) if (!allowed.includes(h)) out[h] = { available: false, reason: 'error', detail: t('not allowed by the organization') }
  return out
}
