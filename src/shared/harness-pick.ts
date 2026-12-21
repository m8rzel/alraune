// Wählbarkeit einer Harness – überall gleich (Koordinator, Thread, Startseite, Regeln, Zeitpläne, Weiterbearbeiten).
// Grundsatz: Gesperrt ist nur, was wirklich nicht geht – nicht installiert oder nicht angemeldet. Alles andere
// (Limit, Fehler bei der Erkennung, Einschränkung am Arbeitsort) bleibt wählbar und wird als Hinweis genannt.
import type { HarnessInfo, HarnessId } from './types'
import { HARNESS_LABELS } from './types'
import { t } from './i18n'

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
    return { pickable: false, reason: t('{harness} is not installed', { harness: label }), hint: t('Settings → Harnesses shows how to install it.'), warning: null }
  if (info?.status === 'not_logged_in')
    return {
      pickable: false,
      reason: t('{harness} is not signed in', { harness: label }),
      hint: t('Run `{command}` in the terminal – then {harness} can be chosen here.', { command: HARNESS_LOGIN_COMMAND[id], harness: label }),
      warning: null
    }
  const warnings: string[] = []
  if (info?.status === 'error') warnings.push(info.detail ? t('Detection uncertain: {detail}', { detail: info.detail }) : t('Detection uncertain – the run will show whether it works'))
  if (opts.limited) warnings.push(t('Limit reached – works again once the quota resets'))
  if (opts.locationNote) warnings.push(opts.locationNote)
  return { pickable: true, reason: null, hint: null, warning: warnings.length ? warnings.join(' · ') : null }
}
