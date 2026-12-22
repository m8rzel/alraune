// Selectability of a harness – the same everywhere (coordinator, thread, start page, rules, schedules, continue editing).
// Principle: only what really does not work is blocked – not installed or not signed in. Everything else
// (limit, detection error, restriction at the working location) stays selectable and is mentioned as a note.
import type { HarnessInfo, HarnessId } from './types'
import { HARNESS_LABELS } from './types'
import { t } from './i18n'

/** Command to sign in per harness (same as in src/main/harness/login.ts). */
export const HARNESS_LOGIN_COMMAND: Record<HarnessId, string> = {
  'claude-code': 'claude',
  codex: 'codex login',
  gemini: 'gemini',
  opencode: 'opencode auth login',
  grok: 'grok login'
}

export interface HarnessPickability {
  pickable: boolean
  /** Set if not selectable: why. */
  reason: string | null
  /** How to fix it (e.g. login command). */
  hint: string | null
  /** Selectable, but with a restriction (limit, detection error, working location). */
  warning: string | null
}

/**
 * info undefined = status still unknown → selectable (the run reports if it does not work).
 * limited = quota reached (from the usage display).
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
