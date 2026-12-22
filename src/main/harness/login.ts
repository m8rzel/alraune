// Login states of the harnesses: which command signs the user in, and when are they signed in.
// Leitstand never signs in itself – the UI only shows the command, the user runs it in the terminal.
// Pure functions without Electron, testable.
import { MAIN_ACCOUNT } from '@shared/api/harness-accounts'
import type { HarnessLoginHint } from '@shared/api/harness-login'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { t as tr } from '@shared/i18n'

/** Command the user runs themselves in the terminal, per harness. after: English source text, displayed with t(). */
export const LOGIN_COMMANDS: Record<HarnessId, { command: string; after: string }> = {
  'claude-code': { command: 'claude', after: 'Type “/login” in the program and confirm in the browser.' },
  codex: { command: 'codex login', after: 'Confirm in the browser with your ChatGPT account.' },
  gemini: { command: 'gemini', after: 'On first start choose “Login with Google” and confirm in the browser.' },
  opencode: { command: 'opencode auth login', after: 'Choose a provider and follow the instructions.' },
  grok: { command: 'grok login', after: 'Confirm in the browser with your xAI account (without a browser: `grok login --device-auth`).' }
}

/**
 * Does this harness need a login? null = no (connected, not installed or error).
 * OpenCode reports loggedIn=null without credentials (local models via Ollama work without) → soft hint.
 */
export function loginHintFor(h: Pick<HarnessInfo, 'id' | 'label' | 'installed' | 'loggedIn' | 'status' | 'detail' | 'accounts'>): HarnessLoginHint | null {
  const cmd = LOGIN_COMMANDS[h.id]
  if (!cmd || !h.installed) return null
  // Additional account: the plain command would sign in the main account instead
  const account = h.accounts?.find((a) => a.isDefault && a.id !== MAIN_ACCOUNT)
  if (h.status === 'not_logged_in' && account) return { harness: h.id, label: `${h.label} (${account.label})`, command: account.loginCommand, after: tr('Confirm in the browser with the account you want to use here.'), optional: false }
  if (h.status === 'not_logged_in') return { harness: h.id, label: h.label, command: cmd.command, after: tr(cmd.after), optional: false }
  if (h.id === 'opencode' && h.status === 'connected' && h.loggedIn !== true)
    return { harness: h.id, label: h.label, command: cmd.command, after: tr(cmd.after), optional: true }
  return null
}

/** Is the harness signed in (or usable without login)? */
export function isLoggedIn(h: Pick<HarnessInfo, 'status' | 'loggedIn'>): boolean {
  return h.status === 'connected' && h.loggedIn !== false
}

/**
 * Compares two detection states: which harnesses changed and which
 * were just signed in (login needed before, not anymore).
 */
export function diffLogin(prev: HarnessInfo[] | null, next: HarnessInfo[]): { changed: HarnessId[]; loggedIn: HarnessId[] } {
  const changed: HarnessId[] = []
  const loggedIn: HarnessId[] = []
  for (const n of next) {
    const p = prev?.find((x) => x.id === n.id)
    if (!p) {
      changed.push(n.id)
      continue
    }
    if (p.status !== n.status || p.loggedIn !== n.loggedIn || p.plan !== n.plan || p.installed !== n.installed || JSON.stringify(p.accounts) !== JSON.stringify(n.accounts)) changed.push(n.id)
    if (loginHintFor(p) && !loginHintFor(n) && isLoggedIn(n)) loggedIn.push(n.id)
  }
  return { changed, loggedIn }
}
