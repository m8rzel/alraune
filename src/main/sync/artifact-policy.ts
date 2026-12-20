// Richtlinie „Artefakt-Connectors“ einer Organisation (OrgPolicies.artifactConnectors): ob Live-Seiten in Projekten der
// Organisation Connectors nutzen dürfen – aus, nur lesend (Standard), auch schreibend (mit Bestätigung je Aufruf) oder
// schreibend ohne Nachfrage ('auto', siehe shared/live-write.ts) – und welche Connector-Hosts. Wie „Erlaubte Harnesses“ (harness-policy.ts): Der Server speichert und verteilt sie nur,
// diese App hält sich daran (runtime/broker.ts). Eine Regel für kooperative Clients, keine Sperre gegen veränderte Apps.
// Zwischenspeicher in den Einstellungen; Projekt → Organisation kommt aus dem Zwischenspeicher der Harness-Richtlinie.
import { DEFAULT_ARTIFACT_CONNECTORS, parseArtifactConnectors } from '@protocol'
import { autoWritePermitted, LIVE_WRITE_SETTING_KEY, normalizeLiveWriteSetting, type LiveConnectorPolicy, type LiveWriteSetting } from '@shared/live-write'
import { readHarnessPolicy } from './harness-policy'

export const ARTIFACT_POLICY_KEY = 'sync.artifactPolicy'

interface SettingsRepo {
  getSetting<T>(key: string, fallback: T): T
  setSetting(key: string, value: unknown): void
}

/**
 * Eingang prüfen wie parseArtifactConnectors, dazu die Stufe 'auto' (ändern ohne Nachfrage). Eigene Hülle, damit die
 * App 'auto' schon versteht, bevor das Protokoll-Paket des Servers es kennt; null = ungültig.
 * TODO: zurück auf parseArtifactConnectors (und LiveConnectorMode auf den Protokoll-Typ), sobald das Protokoll 'auto' kennt.
 */
export function parseLivePolicy(v: unknown): LiveConnectorPolicy | null {
  if (v && typeof v === 'object' && !Array.isArray(v) && (v as { mode?: unknown }).mode === 'auto') {
    const p = parseArtifactConnectors({ ...(v as object), mode: 'on' })
    return p ? { ...p, mode: 'auto' } : null
  }
  return parseArtifactConnectors(v)
}

/** Wert vom Server → gültige Richtlinie; fehlt sie (älterer Server) oder ist sie kaputt: nur lesend, alle Hosts */
export function normalizeArtifactPolicy(v: unknown): LiveConnectorPolicy {
  return parseLivePolicy(v) ?? DEFAULT_ARTIFACT_CONNECTORS
}

export function readArtifactPolicies(repo: SettingsRepo): Record<string, LiveConnectorPolicy> {
  return repo.getSetting<Record<string, LiveConnectorPolicy>>(ARTIFACT_POLICY_KEY, {}) ?? {}
}

/** Liefert true, wenn sich etwas geändert hat */
export function writeArtifactPolicies(repo: SettingsRepo, orgs: Record<string, LiveConnectorPolicy>): boolean {
  if (JSON.stringify(orgs) === JSON.stringify(readArtifactPolicies(repo))) return false
  repo.setSetting(ARTIFACT_POLICY_KEY, orgs)
  return true
}

/** Richtlinie für ein Projekt; null = keine Einschränkung (kein Projekt einer Organisation) */
export function artifactPolicyFor(repo: SettingsRepo, projectId: string): LiveConnectorPolicy | null {
  const org = readHarnessPolicy(repo).projects[projectId]
  if (!org) return null
  return readArtifactPolicies(repo)[org] ?? DEFAULT_ARTIFACT_CONNECTORS
}

/** Eigene Einstellung „Änderungen in Live-Seiten“ (Einstellungen › Live-Seiten) */
export function readLiveWriteSetting(repo: SettingsRepo): LiveWriteSetting {
  return normalizeLiveWriteSetting(repo.getSetting<unknown>(LIVE_WRITE_SETTING_KEY, 'confirm'))
}

export function writeLiveWriteSetting(repo: SettingsRepo, v: unknown): LiveWriteSetting {
  const next = normalizeLiveWriteSetting(v)
  repo.setSetting(LIVE_WRITE_SETTING_KEY, next)
  return next
}

/** Dürfen Seiten dieses Projekts ohne Bestätigung je Aufruf ändern? Eigene Einstellung und Org-Richtlinie zugleich */
export function autoWriteFor(repo: SettingsRepo, projectId: string): boolean {
  return autoWritePermitted(artifactPolicyFor(repo, projectId), readLiveWriteSetting(repo))
}

/** Passt der Host eines Connectors zur Liste? (exakt oder *.domain; ohne Host – lokale Connectors – nie) */
export function hostAllowed(hosts: readonly string[], host: string | null): boolean {
  if (!host) return false
  const h = host.toLowerCase()
  return hosts.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p))
}
