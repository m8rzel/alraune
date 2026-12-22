// Inkognito-Chat (wie bei claude.ai): lebt nur im Arbeitsspeicher des Hauptprozesses. Nichts davon landet in der
// Datenbank, in der Seitenleiste, im Abgleich, im Gerätewechsel oder im Projektgedächtnis. Beim Verlassen räumt
// der Leitstand die Sitzungsdateien weg, die die Harness selbst angelegt hat (src/main/incognito/).
import type { HarnessId } from '../types'

/**
 * Harnesses für den Inkognito-Chat: nur, wo der lesende Lauf nachweislich ohne MCP-Server und Hooks aus der
 * Nutzer-Konfiguration startet und sich die Sitzungsdateien sicher löschen lassen. Gemini lädt im lesenden Modus noch
 * die MCP-Server und Hooks aus ~/.gemini/settings.json; OpenCode speichert in einer Datenbank. Das Aufräumen kennt
 * Gemini trotzdem schon (src/main/incognito/session-files.ts). Grok läuft dafür mit eigenem HOME (grokIsolationEnv).
 */
export const INCOGNITO_HARNESSES: HarnessId[] = ['claude-code', 'codex', 'grok']

export interface IncognitoMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'error' | 'status'
  text: string
  /** Antwort wird noch geschrieben */
  streaming?: boolean
}

export interface IncognitoChat {
  id: string
  harness: HarnessId
  model: string | null
  status: 'running' | 'idle' | 'failed'
  /** Kurze Zeile, was gerade passiert (null = nichts) */
  step: string | null
  messages: IncognitoMessage[]
}

export interface IncognitoApi {
  /** Neuen Inkognito-Chat mit der ersten Nachricht starten. harness null = automatisch (erste angemeldete). */
  'incognito.start': (input: { prompt: string; harness?: HarnessId | null; model?: string | null }) => IncognitoChat
  'incognito.send': (chatId: string, text: string) => void
  'incognito.stop': (chatId: string) => void
  /** Chat verlassen: Lauf beenden, Sitzungsdateien der Harness und Arbeitsordner löschen, Zustand vergessen. */
  'incognito.end': (chatId: string) => void
}
