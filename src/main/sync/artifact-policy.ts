// An organization's "Artifact connectors" policy (OrgPolicies.artifactConnectors): whether live pages in the
// organization's projects may use connectors – off, read-only (default), also writing (with confirmation per call) or
// writing without asking ('auto', see shared/live-write.ts) – and which connector hosts. Like "Allowed harnesses" (harness-policy.ts): the server only stores and distributes it,
// this app abides by it (runtime/broker.ts). A rule for cooperative clients, not a lock against modified apps.
// Cache in the settings; project → organization comes from the cache of the harness policy.
import { DEFAULT_ARTIFACT_CONNECTORS, parseArtifactConnectors } from '@protocol'
import { autoWritePermitted, LIVE_WRITE_SETTING_KEY, normalizeLiveWriteSetting, type LiveConnectorPolicy, type LiveWriteSetting } from '@shared/live-write'
import { readHarnessPolicy } from './harness-policy'

export const ARTIFACT_POLICY_KEY = 'sync.artifactPolicy'

interface SettingsRepo {
  getSetting<T>(key: string, fallback: T): T
  setSetting(key: string, value: unknown): void
}

/**
 * Check input like parseArtifactConnectors, plus the level 'auto' (change without asking). Own wrapper so the
 * app already understands 'auto' before the server's protocol package knows it; null = invalid.
 * TODO: back to parseArtifactConnectors (and LiveConnectorMode to the protocol type) once the protocol knows 'auto'.
 */
export function parseLivePolicy(v: unknown): LiveConnectorPolicy | null {
  if (v && typeof v === 'object' && !Array.isArray(v) && (v as { mode?: unknown }).mode === 'auto') {
    const p = parseArtifactConnectors({ ...(v as object), mode: 'on' })
    return p ? { ...p, mode: 'auto' } : null
  }
  return parseArtifactConnectors(v)
}

/** Value from the server → valid policy; if it is missing (older server) or broken: read-only, all hosts */
export function normalizeArtifactPolicy(v: unknown): LiveConnectorPolicy {
  return parseLivePolicy(v) ?? DEFAULT_ARTIFACT_CONNECTORS
}

export function readArtifactPolicies(repo: SettingsRepo): Record<string, LiveConnectorPolicy> {
  return repo.getSetting<Record<string, LiveConnectorPolicy>>(ARTIFACT_POLICY_KEY, {}) ?? {}
}

/** Returns true if something changed */
export function writeArtifactPolicies(repo: SettingsRepo, orgs: Record<string, LiveConnectorPolicy>): boolean {
  if (JSON.stringify(orgs) === JSON.stringify(readArtifactPolicies(repo))) return false
  repo.setSetting(ARTIFACT_POLICY_KEY, orgs)
  return true
}

/** Policy for a project; null = no restriction (not a project of an organization) */
export function artifactPolicyFor(repo: SettingsRepo, projectId: string): LiveConnectorPolicy | null {
  const org = readHarnessPolicy(repo).projects[projectId]
  if (!org) return null
  return readArtifactPolicies(repo)[org] ?? DEFAULT_ARTIFACT_CONNECTORS
}

/** Own setting "Changes in live pages" (Settings › Live pages) */
export function readLiveWriteSetting(repo: SettingsRepo): LiveWriteSetting {
  return normalizeLiveWriteSetting(repo.getSetting<unknown>(LIVE_WRITE_SETTING_KEY, 'confirm'))
}

export function writeLiveWriteSetting(repo: SettingsRepo, v: unknown): LiveWriteSetting {
  const next = normalizeLiveWriteSetting(v)
  repo.setSetting(LIVE_WRITE_SETTING_KEY, next)
  return next
}

/** May pages of this project change without confirmation per call? Own setting and org policy combined */
export function autoWriteFor(repo: SettingsRepo, projectId: string): boolean {
  return autoWritePermitted(artifactPolicyFor(repo, projectId), readLiveWriteSetting(repo))
}

/** Does a connector's host match the list? (exact or *.domain; without host – local connectors – never) */
export function hostAllowed(hosts: readonly string[], host: string | null): boolean {
  if (!host) return false
  const h = host.toLowerCase()
  return hosts.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p))
}
