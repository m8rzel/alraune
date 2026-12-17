// Login-Zustände der Harnesses: welcher Befehl meldet den Nutzer an, und wann ist er angemeldet.
// Leitstand meldet nie selbst an – die Oberfläche zeigt nur den Befehl, der Nutzer führt ihn im Terminal aus.
// Reine Funktionen ohne Electron, testbar.
import type { HarnessLoginHint } from '@shared/api/harness-login'
import type { HarnessId, HarnessInfo } from '@shared/types'

/** Befehl, den der Nutzer selbst im Terminal ausführt, je Harness. */
export const LOGIN_COMMANDS: Record<HarnessId, { command: string; after: string }> = {
  'claude-code': { command: 'claude', after: 'Im Programm „/login“ eingeben und im Browser bestätigen.' },
  codex: { command: 'codex login', after: 'Im Browser mit deinem ChatGPT-Konto bestätigen.' },
  gemini: { command: 'gemini', after: 'Beim ersten Start „Login with Google“ wählen und im Browser bestätigen.' },
  opencode: { command: 'opencode auth login', after: 'Anbieter wählen und den Anweisungen folgen.' },
  grok: { command: 'grok login', after: 'Im Browser mit deinem xAI-Konto bestätigen (ohne Browser: `grok login --device-auth`).' }
}

/**
 * Braucht diese Harness einen Login? null = nein (verbunden, nicht installiert oder Fehler).
 * OpenCode meldet ohne Zugänge loggedIn=null (lokale Modelle über Ollama gehen auch ohne) → weicher Hinweis.
 */
export function loginHintFor(h: Pick<HarnessInfo, 'id' | 'label' | 'installed' | 'loggedIn' | 'status' | 'detail'>): HarnessLoginHint | null {
  const cmd = LOGIN_COMMANDS[h.id]
  if (!cmd || !h.installed) return null
  if (h.status === 'not_logged_in') return { harness: h.id, label: h.label, command: cmd.command, after: cmd.after, optional: false }
  if (h.id === 'opencode' && h.status === 'connected' && h.loggedIn !== true)
    return { harness: h.id, label: h.label, command: cmd.command, after: cmd.after, optional: true }
  return null
}

/** Ist die Harness angemeldet (bzw. ohne Login nutzbar)? */
export function isLoggedIn(h: Pick<HarnessInfo, 'status' | 'loggedIn'>): boolean {
  return h.status === 'connected' && h.loggedIn !== false
}

/**
 * Vergleicht zwei Erkennungsstände: welche Harnesses sich geändert haben und welche
 * gerade angemeldet wurden (vorher Login nötig, jetzt nicht mehr).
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
    if (p.status !== n.status || p.loggedIn !== n.loggedIn || p.plan !== n.plan || p.installed !== n.installed) changed.push(n.id)
    if (loginHintFor(p) && !loginHintFor(n) && isLoggedIn(n)) loggedIn.push(n.id)
  }
  return { changed, loggedIn }
}
