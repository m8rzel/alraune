// Einheitliche Schnittstelle für alle Harnesses (Claude Code, Codex, Gemini CLI, OpenCode).
// Ein Adapter startet die offizielle CLI ohne Oberfläche im Arbeitsordner und übersetzt
// ihre Ausgabe in HarnessEvents. Der ThreadManager macht daraus Nachrichten, Status und Checklisten.
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { t as tr } from '@shared/i18n'

/**
 * Wo ein Thread läuft: lokal, in einem Docker-Container auf diesem Mac oder per SSH (z. B. über Tailscale)
 * auf einem anderen Rechner. 'cloud' ist reserviert und wird abgelehnt.
 */
export interface WorkLocation {
  kind: 'local' | 'docker' | 'ssh' | 'cloud'
  /** Arbeitsordner auf dem Ort (lokal und Docker: absoluter Pfad auf diesem Mac, per Bind-Mount gleich im Container; ssh: Pfad auf dem Ziel). */
  cwd: string
  /** ssh: Host (Alias aus ~/.ssh/config oder Tailscale-Name), docker: Container-Name, cloud: Umgebungs-ID. */
  host?: string
}

export interface HarnessRunInput {
  /** Thread-ID; beim Koordinator eine Pseudo-ID (coordinator:<projectId>). */
  threadId: string
  projectId: string
  location: WorkLocation
  /** Der Auftrag bzw. die neue Nachricht des Nutzers. */
  prompt: string
  /** Zusätzlicher System-Kontext: Projekt-Anweisungen, Zielbild, Memory, Routing-Begründung. */
  systemContext: string
  model?: string | null
  effort?: string | null
  /** Vorherige Sitzung fortsetzen (z. B. claude --resume). */
  resumeSessionId?: string | null
  /** MCP-Anbindung an den Leitstand (gemeinsame Werkzeuge). */
  mcp: { url: string; token: string }
  /** Eigene MCP-Server des Nutzers (Connectors), gelten für alle Harnesses. Jeder Adapter bildet sie auf seine Konfiguration ab. */
  extraMcp?: McpServerSpec[]
  /** Skills der Leitstand-Bibliothek (nur lokal): Claude Code lädt sie nativ, die übrigen bekommen sie im Systemkontext. */
  skills?: { name: string; description: string; dir: string }[]
  /** Claude-Plugins der Leitstand-Bibliothek (nur Claude Code, nur lokal): Ordner für --plugin-dir. */
  plugins?: { id: string; dir: string }[]
  /** Von Leitstand verwaltete Plugin-IDs: ihre Fassung aus der Claude-Konfiguration wird für den Lauf abgeschaltet. */
  managedPlugins?: string[]
  /** Für Gerätewechsel/Tests: andere Umgebungsvariablen. */
  env?: Record<string, string>
  /**
   * Inkognito-Chat: Ordner, den die CLI als eigenes HOME bekommt, damit sie keine Nutzer-Konfiguration findet. Nur der
   * Grok-Adapter wertet ihn aus; Claude Code und Codex schalten MCP-Server und Plugins des Nutzers über Argumente ab.
   */
  isolatedHome?: string
  /**
   * 'coordinator': Lauf des Projekt-Koordinators. Er liest nur (keine Datei-Änderungen, keine Befehle) und arbeitet
   * ausschließlich über die Leitstand-Werkzeuge in input.mcp. Jeder Adapter bildet das so gut ab, wie seine CLI es kann.
   */
  role?: 'thread' | 'coordinator'
}

export const isCoordinatorRun = (input: Pick<HarnessRunInput, 'role'>): boolean => input.role === 'coordinator'

/** Bild aus einem Werkzeug-Ergebnis, roh wie von der CLI geliefert (Base64). Geprüft und gespeichert wird im Thread-Manager. */
export interface ToolImage {
  /** Angegebener Typ (image/png …); maßgeblich ist beim Speichern der Dateikopf */
  mediaType: string
  /** Base64 ohne data:-Präfix */
  data: string
}

/** Gemeinsames Event-Format aller Harnesses. */
export type HarnessEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string; /** true = Zwischenstand, der durch ein späteres text-Event ersetzt wird */ partial?: boolean }
  | { type: 'tool_use'; id: string; name: string; input: unknown; summary: string }
  | { type: 'tool_result'; id: string; output: string; isError?: boolean; /** Bilder aus dem Ergebnis (z. B. Screenshot-Werkzeug eines MCP-Servers), nur wenn vorhanden. */ images?: ToolImage[] }
  | { type: 'file_changed'; path: string }
  | { type: 'question'; text: string }
  | { type: 'result'; text: string; costUsd?: number; durationMs?: number; isError?: boolean; /** Token dieses Laufs, nur wenn die CLI sie meldet. */ inputTokens?: number; outputTokens?: number }
  | { type: 'error'; message: string }
  | { type: 'limit'; message: string; resetsAt?: string }
  /** Die CLI wiederholt eine fehlgeschlagene API-Anfrage (z. B. kein Netz); nur Zwischenstand, kein Fehler. */
  | { type: 'retry'; attempt: number; maxRetries?: number; delayMs?: number; error?: string }
  /**
   * Eine per run.inject() nachgereichte Nachricht hat die laufende CLI erreicht (in Reihenfolge des Nachreichens).
   * Claude Code: Rückmeldung per --replay-user-messages bzw. user_message_uuids im result.
   */
  | { type: 'input_ack' }
  | { type: 'exit'; code: number | null }

export interface HarnessRun {
  /** Events in Reihenfolge; endet nach 'exit'. */
  events: AsyncIterable<HarnessEvent>
  /** Laufende Ausführung abbrechen (SIGINT, dann SIGTERM). */
  stop(): Promise<void>
  /** Prozess-ID, falls vorhanden. */
  pid?: number
  /** Nur bei vorgewärmten Läufen: schreibt den Auftrag an stdin und schließt es. */
  send?(text: string): void
  /** Nur bei vorgewärmten Läufen: läuft der Prozess noch? */
  alive?(): boolean
  /**
   * Nur bei Läufen mit offenem Eingabestrom (Claude Code, stream-json): reicht eine weitere Nutzer-Nachricht in den
   * laufenden Prozess nach. false = geht nicht (mehr), z. B. weil der Eingabestrom nach dem Ergebnis schon zu ist.
   */
  inject?(text: string): boolean
}

/**
 * Wie eine Nachricht einen laufenden Lauf erreicht:
 * - 'stream': im laufenden Prozess über run.inject() (die CLI liest sie nach dem aktuellen Werkzeugschritt)
 * - 'after_step': nach dem aktuellen Werkzeugschritt unterbrechen und die Sitzung mit der Nachricht fortsetzen
 * - 'end' (oder fehlend): erst nach dem ganzen Zug als neuer Lauf
 */
export type MidRunInput = 'stream' | 'after_step' | 'end'

/** Kurze, gedächtnislose Antwort ohne Werkzeuge (Live-Seiten, Fähigkeit ask) – nur auf diesem Mac */
export interface SampleInput {
  prompt: string
  system: string
  model?: string | null
}

export interface HarnessAdapter {
  id: HarnessId
  /**
   * Optional: nur, wenn die CLI garantiert ohne Werkzeuge, ohne MCP und ohne gespeicherte Sitzung läuft. Liefert
   * text- (partial = Zuwachs) und result-Events; die Antwort ist der Text des result-Events.
   */
  sample?(input: SampleInput): HarnessRun
  /** Zustellung während eines Laufs (siehe MidRunInput); fehlt = 'end'. Steht je Harness in docs/ARCHITECTURE.md. */
  midRunInput?: MidRunInput
  /** Ist die CLI installiert und angemeldet? Darf nichts installieren oder einloggen. */
  detect(): Promise<HarnessInfo>
  /**
   * Startet einen Lauf. Für Folge-Nachrichten wird start() erneut mit resumeSessionId aufgerufen
   * (send = neuer Lauf mit --resume). Adapter mit dauerhaftem Server (OpenCode) dürfen intern
   * eine Sitzung offen halten.
   */
  start(input: HarnessRunInput): HarnessRun
  /**
   * Optional: Prozess für die nächste Nachricht schon starten (Hooks, MCP, Sitzung laden), Auftrag kommt später.
   * start() mit sonst gleichen Eingaben übernimmt ihn, sonst wird er verworfen. prompt wird ignoriert.
   */
  prewarm?(input: HarnessRunInput): void
  /** Vorgewärmte Prozesse beenden: einen Thread oder alle. */
  discardWarm?(threadId?: string): Promise<void>
  /** Anzahl vorgewärmter Prozesse. */
  warmCount?(): number
  /** Läuft für diesen Thread ein vorgewärmter Prozess? */
  isWarm?(threadId: string): boolean
}

/** Erlaubte Zeichen für SSH-Hosts und Container-Namen (kein führendes „-“, damit nichts als Option gelesen wird). */
export const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@:%+-]*$/

/**
 * Arbeitsort aus Project.location ('local' | 'docker:<container>' | 'ssh:<host>' | 'cloud:<umgebung>').
 */
export function workLocationFor(location: string, cwd: string): WorkLocation {
  const [kind, ...rest] = (location || 'local').split(':')
  const host = rest.join(':').trim()
  let loc: WorkLocation
  if (kind === 'local' || !kind) loc = { kind: 'local', cwd }
  else if (kind === 'ssh' || kind === 'docker') {
    if (!HOST_RE.test(host)) throw new Error(tr('Invalid work location “{location}”', { location }))
    loc = { kind, cwd, host }
  } else if (kind === 'cloud') loc = { kind, cwd, host }
  else throw new Error(tr('Unknown work location “{location}”', { location }))
  return loc
}

/** Läuft dieser Ort? Lokal, Docker und SSH ja; Cloud noch nicht. */
export function isLocationSupported(loc: WorkLocation): boolean {
  return loc.kind === 'local' || loc.kind === 'docker' || loc.kind === 'ssh'
}

/** Wirft UnsupportedLocationError für Orte, die (noch) nicht laufen. */
export function assertLocationSupported(loc: WorkLocation): void {
  if (!isLocationSupported(loc)) throw new UnsupportedLocationError(loc)
}

export class UnsupportedLocationError extends Error {
  constructor(loc: WorkLocation) {
    super(tr('Work location “{location}” is not supported yet – threads run locally, in Docker or via SSH.', { location: `${loc.kind}${loc.host ? ':' + loc.host : ''}` }))
  }
}

/** Koordinator: nur Connectors über Leitstands Proxy (Web, Pfad /connector/) – zweite Sicherung neben coordinatorConnectors. */
export function coordinatorExtraMcp(input: HarnessRunInput): HarnessRunInput['extraMcp'] {
  const origin = (u: string) => {
    try {
      return new URL(u).origin
    } catch {
      return null
    }
  }
  const own = input.mcp?.url ? origin(input.mcp.url) : null
  // Nur Leitstands eigener Endpunkt (gleiche Herkunft wie mcp.url) mit Pfad /connector/<id>
  return (input.extraMcp ?? []).filter((c) => c.transport === 'http' && !!c.url && !!own && origin(c.url) === own && /\/connector\/[A-Za-z0-9_-]+(\?|$)/.test(c.url))
}
