// Richtlinie „Erlaubte Harnesses“ einer Organisation (OrgPolicies.allowedHarnesses). Der Server speichert und verteilt
// sie nur – Läufe passieren auf den Geräten. Diese App hält sich daran beim Start eines Laufs (Thread, Koordinator) und
// in der Harness-Auswahl. Das ist eine Regel für kooperative Clients, keine Sperre: eine veränderte App kann sie
// übergehen, und der Server kann das nicht erkennen (siehe docs/CRYPTO.md).
// Zwischenspeicher in den Einstellungen, damit die Regel auch offline und direkt nach dem App-Start gilt:
// Organisation → erlaubte Harnesses, Projekt → Organisation. Unbekannt = keine Einschränkung.
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import type { HarnessAvailability } from '../routing/router'
import { t } from '@shared/i18n'

export const HARNESS_POLICY_KEY = 'sync.harnessPolicy'

export interface HarnessPolicyCache {
  /** null = alle erlaubt */
  orgs: Record<string, HarnessId[] | null>
  /** Projekt (lokale ID) → Organisation */
  projects: Record<string, string>
}

interface SettingsRepo {
  getSetting<T>(key: string, fallback: T): T
  setSetting(key: string, value: unknown): void
}

const EMPTY: HarnessPolicyCache = { orgs: {}, projects: {} }

/** Liste vom Server → bekannte Harnesses. Unbekannte Kennungen (neuere App) fallen weg; bleibt nichts, ist nichts erlaubt. */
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

/** Erlaubte Harnesses für ein Projekt; null = keine Einschränkung (kein Org-Projekt oder alle erlaubt) */
export function allowedHarnessesFor(repo: SettingsRepo, projectId: string): HarnessId[] | null {
  const c = readHarnessPolicy(repo)
  const org = c.projects[projectId]
  if (!org) return null
  return c.orgs[org] ?? null
}

/** Hinweis, warum eine Harness in diesem Projekt gesperrt ist – null, wenn sie laufen darf */
export function harnessPolicyBlock(repo: SettingsRepo, projectId: string, harness: HarnessId): string | null {
  const allowed = allowedHarnessesFor(repo, projectId)
  if (!allowed || allowed.includes(harness)) return null
  const names = allowed.map((h) => HARNESS_LABELS[h]).join(', ')
  return names
    ? t('The organization only allows in this project: {names}', { names })
    : t('The organization allows none of the harnesses available here in this project')
}

/** Gesperrte Harnesses eines Projekts mit Grund (für die Auswahl in der Oberfläche) */
export function blockedHarnesses(repo: SettingsRepo, projectId: string): Partial<Record<HarnessId, string>> {
  const out: Partial<Record<HarnessId, string>> = {}
  for (const h of HARNESS_IDS) {
    const why = harnessPolicyBlock(repo, projectId, h)
    if (why) out[h] = why
  }
  return out
}

/** Verfügbarkeit fürs Routing: gesperrte Harnesses gelten als nicht verfügbar (Routing und Ausweich wählen dann eine erlaubte) */
export function applyHarnessPolicy(av: HarnessAvailability, repo: SettingsRepo, projectId: string | null | undefined): HarnessAvailability {
  if (!projectId) return av
  const allowed = allowedHarnessesFor(repo, projectId)
  if (!allowed) return av
  const out: HarnessAvailability = { ...av }
  for (const h of HARNESS_IDS) if (!allowed.includes(h)) out[h] = { available: false, reason: 'error', detail: t('not allowed by the organization') }
  return out
}
