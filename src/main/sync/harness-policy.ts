// Richtlinie „Erlaubte Harnesses“ einer Organisation (OrgPolicies.allowedHarnesses). Der Server speichert sie nur;
// durchgesetzt wird sie hier beim Start eines Laufs (Thread, Koordinator) und in der Harness-Auswahl.
// Zwischenspeicher in den Einstellungen, damit die Regel auch offline und direkt nach dem App-Start gilt:
// Organisation → erlaubte Harnesses, Projekt → Organisation. Unbekannt = keine Einschränkung.
import { HARNESS_IDS, HARNESS_LABELS, type HarnessId } from '@shared/types'
import type { HarnessAvailability } from '../routing/router'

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
    ? `Die Organisation erlaubt in diesem Projekt nur: ${names}`
    : 'Die Organisation erlaubt in diesem Projekt keine der hier verfügbaren Harnesses'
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

/** Lauf verweigern, wenn die Richtlinie die Harness nicht erlaubt */
export class HarnessPolicyError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'HarnessPolicyError'
  }
}

export function assertHarnessAllowed(repo: SettingsRepo, projectId: string, harness: HarnessId): void {
  const why = harnessPolicyBlock(repo, projectId, harness)
  if (why) throw new HarnessPolicyError(`${HARNESS_LABELS[harness]} ist gesperrt. ${why}.`)
}

/** Verfügbarkeit fürs Routing: gesperrte Harnesses gelten als nicht verfügbar (Routing und Ausweich wählen dann eine erlaubte) */
export function applyHarnessPolicy(av: HarnessAvailability, repo: SettingsRepo, projectId: string | null | undefined): HarnessAvailability {
  if (!projectId) return av
  const allowed = allowedHarnessesFor(repo, projectId)
  if (!allowed) return av
  const out: HarnessAvailability = { ...av }
  for (const h of HARNESS_IDS) if (!allowed.includes(h)) out[h] = { available: false, reason: 'error', detail: 'von der Organisation nicht erlaubt' }
  return out
}
