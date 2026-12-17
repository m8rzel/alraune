// IPC-Kanäle und Typen für Phase 2: Rechte je Projekt, Kontingente, Modell/Aufwand und Harness-Wechsel im Thread.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { HarnessId, Thread } from '../types'

// ---------------------------------------------------------------------------------------------
// Rechte je Projekt

/** Was mit Netzwerkzugriffen (curl, git push, WebFetch …) passiert. */
export type NetworkPolicy = 'ask' | 'allow' | 'deny'

export interface ProjectPermissions {
  projectId: string
  /** Zusätzlich erlaubte Ordner (absolut). Projekt- und Thread-Arbeitsordner sind immer erlaubt; außerhalb nur mit Rückfrage. */
  allowedDirs: string[]
  /** Befehlsmuster ohne Rückfrage, z. B. „git status“, „npm test“, „npm run *“. Präfix-Vergleich, „*“ = beliebig. */
  autoAllow: string[]
  /** Befehlsmuster, die immer eine Rückfrage auslösen (gehen vor „ohne Rückfrage“), z. B. „git push“, „rm -rf“. */
  alwaysAsk: string[]
  /** Befehlsmuster, die immer abgelehnt werden. */
  deny: string[]
  /** Werkzeuge (nicht Shell), die ohne Rückfrage laufen dürfen, z. B. „WebFetch“. */
  allowTools: string[]
  /** Werkzeuge (nicht Shell), die immer abgelehnt werden, z. B. „mcp__github“ oder „mcp__github__delete_repo“ (Connector-Rechte). */
  denyTools?: string[]
  network: NetworkPolicy
  updatedAt: string | null
}

export type PermissionVerdict = 'allow' | 'ask' | 'deny'

export interface PermissionCheck {
  verdict: PermissionVerdict
  /** Menschenlesbarer Grund, z. B. „passt zu ‚git status‘ (ohne Rückfrage)“. */
  reason: string
  /** Darf eine Karte „Immer erlauben in diesem Projekt“ anbieten? (nicht bei „immer fragen“) */
  canRemember: boolean
  /** Was „immer erlauben“ in die Projekt-Rechte schreiben würde. */
  remember: { kind: 'command' | 'dir' | 'tool' | 'network'; value: string } | null
}

/** Wie weit sich die Projekt-Rechte je Harness durchsetzen lassen (ehrlich für die Oberfläche). */
export interface HarnessEnforcement {
  harness: HarnessId
  /** 'full' = Rückfrage je Aufruf möglich, 'partial' = nur Sandbox/Listen, 'none' = nicht durchsetzbar. */
  level: 'full' | 'partial' | 'none'
  enforced: string[]
  notEnforced: string[]
}

// ---------------------------------------------------------------------------------------------
// Kontingente

export interface QuotaWindow {
  /** z. B. „5 Stunden“, „7 Tage“, „30 Tage“. */
  label: string
  /** 0..100, null = unbekannt. */
  usedPercent: number | null
  resetsAt: string | null
}

export interface HarnessUsage {
  /** Läufe der letzten 7 Tage (aus eigenen Daten). */
  runs: number
  /** Summe der von der CLI gemeldeten Kosten (Claude Code: Listenpreis-Gegenwert), null = keine Angabe. */
  costUsd: number | null
  inputTokens: number | null
  outputTokens: number | null
}

export interface HarnessQuota {
  harness: HarnessId
  /** 'limited' = im Limit bis limitedUntil; 'ok' = zuletzt erlaubt; 'unknown' = nichts Verlässliches lesbar. */
  status: 'ok' | 'limited' | 'unknown'
  limitedUntil: string | null
  lastLimit: { message: string; at: string; resetsAt: string | null } | null
  /** Echte Füllstände, nur wenn die CLI sie selbst meldet. Leer = unbekannt. */
  windows: QuotaWindow[]
  /** Woher die Füllstände stammen und wann zuletzt gelesen. */
  source: string | null
  observedAt: string | null
  plan: string | null
  week: HarnessUsage
}

export interface OllamaStatus {
  /** Binärdatei im PATH gefunden. */
  installed: boolean
  /** Server antwortet auf /api/tags. */
  running: boolean
  baseUrl: string
  /** Modelle, die chatten können (ohne reine Embedding-Modelle). */
  models: string[]
  /** Nur-Embedding-Modelle (für OpenCode nicht nutzbar). */
  embeddingOnly: string[]
  detail: string
}

// ---------------------------------------------------------------------------------------------
// Modell und Aufwand

/** Aufwand-Stufen je Harness (leer = die CLI kennt keine Aufwand-Option). */
export const HARNESS_EFFORTS: Record<HarnessId, string[]> = {
  // Wie die CLIs sie anbieten: claude --effort (low … max), Codex model_reasoning_effort (Modell-Liste im models_cache)
  'claude-code': ['low', 'medium', 'high', 'xhigh', 'max'],
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  gemini: [],
  opencode: ['low', 'medium', 'high'],
  // Grok kennt mehr Stufen (none … max), Leitstand bietet die drei gemeinsamen an (--reasoning-effort)
  grok: ['low', 'medium', 'high']
}

export const EFFORT_LABELS: Record<string, string> = { low: 'Niedrig', medium: 'Mittel', high: 'Hoch', xhigh: 'Sehr hoch', max: 'Maximum' }

export interface ThreadSessionInfo {
  harness: HarnessId
  sessionId: string
  updatedAt: string
}

export interface Phase2Api {
  'permissions.get': (projectId: string) => ProjectPermissions
  'permissions.save': (projectId: string, patch: Partial<Omit<ProjectPermissions, 'projectId' | 'updatedAt'>>) => ProjectPermissions
  'permissions.check': (projectId: string, toolName: string, input: Record<string, unknown>) => PermissionCheck
  'permissions.enforcement': (projectId: string) => HarnessEnforcement[]

  'quota.list': () => HarnessQuota[]
  'quota.refresh': () => HarnessQuota[]
  'ollama.status': () => OllamaStatus

  /** Modell/Aufwand für die nächste Nachricht. forHarness ≠ Thread-Harness = vorgemerkt für den Wechsel. */
  'threads.setModel': (threadId: string, model: string | null, effort: string | null, forHarness?: HarnessId) => Thread
  'threads.sessions': (threadId: string) => ThreadSessionInfo[]
}
