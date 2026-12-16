// Einheitliche Schnittstelle für alle Harnesses (Claude Code, Codex, Gemini CLI, OpenCode).
// Ein Adapter startet die offizielle CLI ohne Oberfläche im Arbeitsordner und übersetzt
// ihre Ausgabe in HarnessEvents. Der ThreadManager macht daraus Nachrichten, Status und Checklisten.
import type { HarnessId, HarnessInfo } from '@shared/types'

/** Wo ein Thread läuft. Heute nur lokal; ssh/cloud kommen später ohne Umbau dazu. */
export interface WorkLocation {
  kind: 'local' | 'ssh' | 'cloud'
  /** Arbeitsordner auf dem Ort (lokal: absoluter Pfad). */
  cwd: string
  /** ssh: Hostname, cloud: Umgebungs-ID. */
  host?: string
}

export interface HarnessRunInput {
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
  /** Für Gerätewechsel/Tests: andere Umgebungsvariablen. */
  env?: Record<string, string>
}

/** Gemeinsames Event-Format aller Harnesses. */
export type HarnessEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string; /** true = Zwischenstand, der durch ein späteres text-Event ersetzt wird */ partial?: boolean }
  | { type: 'tool_use'; id: string; name: string; input: unknown; summary: string }
  | { type: 'tool_result'; id: string; output: string; isError?: boolean }
  | { type: 'file_changed'; path: string }
  | { type: 'question'; text: string }
  | { type: 'result'; text: string; costUsd?: number; durationMs?: number; isError?: boolean }
  | { type: 'error'; message: string }
  | { type: 'limit'; message: string; resetsAt?: string }
  | { type: 'exit'; code: number | null }

export interface HarnessRun {
  /** Events in Reihenfolge; endet nach 'exit'. */
  events: AsyncIterable<HarnessEvent>
  /** Laufende Ausführung abbrechen (SIGINT, dann SIGTERM). */
  stop(): Promise<void>
  /** Prozess-ID, falls vorhanden. */
  pid?: number
}

export interface HarnessAdapter {
  id: HarnessId
  /** Ist die CLI installiert und angemeldet? Darf nichts installieren oder einloggen. */
  detect(): Promise<HarnessInfo>
  /**
   * Startet einen Lauf. Für Folge-Nachrichten wird start() erneut mit resumeSessionId aufgerufen
   * (send = neuer Lauf mit --resume). Adapter mit dauerhaftem Server (OpenCode) dürfen intern
   * eine Sitzung offen halten.
   */
  start(input: HarnessRunInput): HarnessRun
}

/**
 * Arbeitsort aus Project.location ('local' | 'ssh:<host>' | 'cloud:<umgebung>').
 * Heute läuft nur 'local'; entfernte Orte werden hier ergänzt, ohne dass Adapter oder Manager umgebaut werden.
 */
export function workLocationFor(location: string, cwd: string): WorkLocation {
  const [kind, ...rest] = location.split(':')
  if (kind === 'local' || !kind) return { kind: 'local', cwd }
  if (kind === 'ssh' || kind === 'cloud') return { kind, cwd, host: rest.join(':') }
  throw new Error(`Unbekannter Arbeitsort „${location}“`)
}

export class UnsupportedLocationError extends Error {
  constructor(loc: WorkLocation) {
    super(`Arbeitsort „${loc.kind}${loc.host ? ':' + loc.host : ''}“ wird noch nicht unterstützt – bisher laufen Threads nur lokal.`)
  }
}
