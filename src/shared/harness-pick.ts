// Wählbarkeit einer Harness – überall gleich (Koordinator, Thread, Startseite, Regeln, Zeitpläne, Weiterbearbeiten).
// Grundsatz: Gesperrt ist nur, was wirklich nicht geht – nicht installiert oder nicht angemeldet. Alles andere
// (Limit, Fehler bei der Erkennung, Einschränkung am Arbeitsort) bleibt wählbar und wird als Hinweis genannt.
import type { HarnessInfo, HarnessId } from './types'
import { HARNESS_LABELS } from './types'

/** Befehl zum Anmelden je Harness (gleich wie in src/main/harness/login.ts). */
export const HARNESS_LOGIN_COMMAND: Record<HarnessId, string> = {
  'claude-code': 'claude',
  codex: 'codex login',
  gemini: 'gemini',
  opencode: 'opencode auth login',
  grok: 'grok login'
}

export interface HarnessPickability {
  pickable: boolean
  /** Gesetzt, wenn nicht wählbar: warum. */
  reason: string | null
  /** Wie man es behebt (z. B. Login-Befehl). */
  hint: string | null
  /** Wählbar, aber mit Einschränkung (Limit, Erkennungsfehler, Arbeitsort). */
  warning: string | null
}

/**
 * info undefined = Status noch unbekannt → wählbar (der Lauf meldet, falls es nicht klappt).
 * limited = Kontingent erreicht (aus der Nutzungsanzeige).
 */
export function harnessPickability(id: HarnessId, info: HarnessInfo | undefined | null, opts: { limited?: boolean; locationNote?: string | null } = {}): HarnessPickability {
  const label = HARNESS_LABELS[id]
  if (info?.status === 'not_installed')
    return { pickable: false, reason: `${label} ist nicht installiert`, hint: 'Unter Einstellungen → Harnesses siehst du, wie du sie installierst.', warning: null }
  if (info?.status === 'not_logged_in')
    return {
      pickable: false,
      reason: `${label} ist nicht angemeldet`,
      hint: `Im Terminal \`${HARNESS_LOGIN_COMMAND[id]}\` ausführen – danach ist ${label} hier wählbar.`,
      warning: null
    }
  const warnings: string[] = []
  if (info?.status === 'error') warnings.push(info.detail ? `Erkennung unsicher: ${info.detail}` : 'Erkennung unsicher – der Lauf zeigt, ob es klappt')
  if (opts.limited) warnings.push('Limit erreicht – läuft wieder, sobald das Kontingent zurückgesetzt ist')
  if (opts.locationNote) warnings.push(opts.locationNote)
  return { pickable: true, reason: null, hint: null, warning: warnings.length ? warnings.join(' · ') : null }
}
