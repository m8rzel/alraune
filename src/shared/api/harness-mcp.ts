// IPC-Kanäle und Typen: eigene MCP-Server, die eine Harness aus der Konfiguration des Nutzers mitbringt.
// Nur Name, Art und Fundort – keine Befehle, URLs, Kopfzeilen, Umgebungsvariablen oder Tokens.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { HarnessId } from '../types'

export interface HarnessUserMcpServer {
  name: string
  transport: 'http' | 'stdio' | 'sse' | 'unknown'
  /** Fundort, z. B. „~/.gemini/settings.json“ (Home als ~). */
  origin: string
  /** In der Quelle abgeschaltet (enabled = false / disabled = true). */
  disabled: boolean
}

export interface HarnessUserMcp {
  harness: HarnessId
  servers: HarnessUserMcpServer[]
  /** Nicht lesbare/kaputte Dateien: nur Pfad, Zeile, Spalte – nie Inhalt. */
  errors: string[]
}

export interface HarnessMcpApi {
  /** Eigene MCP-Server je Harness (nur lesend, aus den Konfigurationsdateien der CLIs). */
  'harness.userMcp': () => HarnessUserMcp[]
}
