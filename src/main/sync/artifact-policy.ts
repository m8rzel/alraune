// Richtlinie „Artefakt-Connectors“ einer Organisation (OrgPolicies.artifactConnectors): ob Live-Seiten in Projekten der
// Organisation Connectors nutzen dürfen – aus, nur lesend (Standard) oder auch schreibend (mit Bestätigung je Aufruf) –
// und welche Connector-Hosts. Wie „Erlaubte Harnesses“ (harness-policy.ts): Der Server speichert und verteilt sie nur,
// diese App hält sich daran (runtime/broker.ts). Eine Regel für kooperative Clients, keine Sperre gegen veränderte Apps.
// Zwischenspeicher in den Einstellungen; Projekt → Organisation kommt aus dem Zwischenspeicher der Harness-Richtlinie.
import { DEFAULT_ARTIFACT_CONNECTORS, parseArtifactConnectors, type ArtifactConnectorPolicy } from '@protocol'
import { readHarnessPolicy } from './harness-policy'

export const ARTIFACT_POLICY_KEY = 'sync.artifactPolicy'

interface SettingsRepo {
  getSetting<T>(key: string, fallback: T): T
  setSetting(key: string, value: unknown): void
}

/** Wert vom Server → gültige Richtlinie; fehlt sie (älterer Server) oder ist sie kaputt: nur lesend, alle Hosts */
export function normalizeArtifactPolicy(v: unknown): ArtifactConnectorPolicy {
  return parseArtifactConnectors(v) ?? DEFAULT_ARTIFACT_CONNECTORS
}

export function readArtifactPolicies(repo: SettingsRepo): Record<string, ArtifactConnectorPolicy> {
  return repo.getSetting<Record<string, ArtifactConnectorPolicy>>(ARTIFACT_POLICY_KEY, {}) ?? {}
}

/** Liefert true, wenn sich etwas geändert hat */
export function writeArtifactPolicies(repo: SettingsRepo, orgs: Record<string, ArtifactConnectorPolicy>): boolean {
  if (JSON.stringify(orgs) === JSON.stringify(readArtifactPolicies(repo))) return false
  repo.setSetting(ARTIFACT_POLICY_KEY, orgs)
  return true
}

/** Richtlinie für ein Projekt; null = keine Einschränkung (kein Projekt einer Organisation) */
export function artifactPolicyFor(repo: SettingsRepo, projectId: string): ArtifactConnectorPolicy | null {
  const org = readHarnessPolicy(repo).projects[projectId]
  if (!org) return null
  return readArtifactPolicies(repo)[org] ?? DEFAULT_ARTIFACT_CONNECTORS
}

/** Passt der Host eines Connectors zur Liste? (exakt oder *.domain; ohne Host – lokale Connectors – nie) */
export function hostAllowed(hosts: readonly string[], host: string | null): boolean {
  if (!host) return false
  const h = host.toLowerCase()
  return hosts.some((p) => (p.startsWith('*.') ? h.endsWith(p.slice(1)) : h === p))
}
