// Incognito chat (as on claude.ai): lives only in the main process's memory. None of it ends up in the
// database, the sidebar, sync, device switching or project memory. On leaving, Leitstand
// cleans up the session files the harness itself created (src/main/incognito/).
import type { HarnessId } from '../types'

/**
 * Harnesses for the incognito chat: only where the read-only run demonstrably starts without MCP servers and hooks from the
 * user configuration and the session files can be deleted safely. In read-only mode Gemini still loads
 * the MCP servers and hooks from ~/.gemini/settings.json; OpenCode stores into a database. The cleanup already knows
 * Gemini anyway (src/main/incognito/session-files.ts). Grok runs with its own HOME for this (grokIsolationEnv).
 */
export const INCOGNITO_HARNESSES: HarnessId[] = ['claude-code', 'codex', 'grok']

export interface IncognitoMessage {
  id: string
  role: 'user' | 'assistant' | 'tool' | 'error' | 'status'
  text: string
  /** Answer is still being written */
  streaming?: boolean
}

export interface IncognitoChat {
  id: string
  harness: HarnessId
  model: string | null
  status: 'running' | 'idle' | 'failed'
  /** Short line about what is happening right now (null = nothing) */
  step: string | null
  messages: IncognitoMessage[]
}

export interface IncognitoApi {
  /** Start a new incognito chat with the first message. harness null = automatic (first signed-in one). */
  'incognito.start': (input: { prompt: string; harness?: HarnessId | null; model?: string | null }) => IncognitoChat
  'incognito.send': (chatId: string, text: string) => void
  'incognito.stop': (chatId: string) => void
  /** Leave the chat: end the run, delete the harness's session files and the working folder, forget the state. */
  'incognito.end': (chatId: string) => void
}
