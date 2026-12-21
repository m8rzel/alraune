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
  /**
   * Rechte-Stufe dieses Projekts, falls sie von der globalen abweicht (null = globale Stufe). Nur lesend: gesetzt wird
   * sie über 'permissions.setLevel', gespeichert in den Einstellungen (nicht in den Projekt-Rechten; wandert ab Protokoll v3 mit).
   */
  levelOverride?: PermissionLevel | null
  /** Wirksame Stufe (Projekt vor global). Nur in den wirksamen Rechten für Prüfung und Harness gesetzt; fehlt = „Nachfragen“. */
  level?: PermissionLevel
  /** Wirksame Heikel-Schalter (nur in den wirksamen Rechten gesetzt; fehlt = alle an). */
  sensitive?: Partial<Record<SensitiveId, boolean>>
}

/**
 * Rechte-Stufe:
 * - 'free': alles ohne Nachfrage (nur ausdrücklich Abgelehntes bleibt abgelehnt).
 * - 'workspace': lesen überall, schreiben und ausführen im Arbeitsordner ohne Nachfrage; Nachfrage nur bei Heiklem.
 * - 'ask': wie bisher – alles außer den Mustern „ohne Rückfrage“ wird gefragt.
 */
export type PermissionLevel = 'free' | 'workspace' | 'ask'

/** label/hint: English, shown with t(). */
export const PERMISSION_LEVELS: { id: PermissionLevel; label: string; hint: string }[] = [
  { id: 'free', label: 'Unrestricted', hint: 'Everything without asking. Only what is explicitly denied stays blocked.' },
  {
    id: 'workspace',
    label: 'Unrestricted in the working folder',
    hint: 'Read anywhere, write and run in the working folder without asking. Asks only for sensitive actions (list below).'
  },
  { id: 'ask', label: 'Ask first', hint: 'Every command except the “no confirmation” patterns needs your approval.' }
]

export const DEFAULT_PERMISSION_LEVEL: PermissionLevel = 'workspace'

/** Einträge der Heikel-Liste (Stufe „Frei im Arbeitsordner“). */
export type SensitiveId = 'outsideWrite' | 'sudo' | 'publish' | 'credentials' | 'system' | 'remote'

/** label/hint: English, shown with t(). */
export const SENSITIVE_ITEMS: { id: SensitiveId; label: string; hint: string }[] = [
  { id: 'outsideWrite', label: 'Deleting or overwriting outside the working folder', hint: 'rm, mv, cp, tee, sed -i, redirects > … to paths outside the project, worktree, allowed folders and /tmp' },
  { id: 'sudo', label: 'sudo and elevated privileges', hint: 'sudo, doas, su, pkexec' },
  { id: 'publish', label: 'git push and publishing', hint: 'git push, npm/pnpm/yarn/cargo publish, docker push, gh release/pr merge …' },
  { id: 'credentials', label: 'Keys and credentials', hint: '~/.ssh, ~/.aws, ~/.gnupg, Keychain (security), ~/.netrc, .env outside the working folder …' },
  { id: 'system', label: 'System settings', hint: 'defaults write, launchctl, systemsetup, networksetup, pmset, crontab …' },
  { id: 'remote', label: 'Commands on other machines', hint: 'ssh, scp, sftp, rsync to another machine' }
]

/** Rechte, die für alle Projekte und Chats ohne Projekt gelten (Einstellungen → Rechte). */
export interface GlobalPermissions {
  level: PermissionLevel
  /** Heikel-Liste: false = Eintrag abgeschaltet (fragt nicht mehr). */
  sensitive: Record<SensitiveId, boolean>
  /** „Immer erlauben – überall“: Befehlsmuster, Ordner und Werkzeuge für alle Projekte. */
  autoAllow: string[]
  allowedDirs: string[]
  allowTools: string[]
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
  /** Welcher Eintrag der Heikel-Liste die Rückfrage auslöst (Stufe „Frei im Arbeitsordner“). */
  sensitive?: SensitiveId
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

/** English labels; show them with t(EFFORT_LABELS[effort]). */
export const EFFORT_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Very high', max: 'Maximum' }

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
  /** Rechte-Stufe des Projekts setzen (null = globale Stufe). Nur über die Oberfläche. */
  'permissions.setLevel': (projectId: string, level: PermissionLevel | null) => ProjectPermissions
  'permissions.global.get': () => GlobalPermissions
  /** Globale Stufe, Heikel-Liste und „überall erlaubt“-Listen. Nur über die Oberfläche (kein MCP-Werkzeug, kein Koordinator). */
  'permissions.global.save': (patch: Partial<Omit<GlobalPermissions, 'updatedAt'>>) => GlobalPermissions

  'quota.list': () => HarnessQuota[]
  'quota.refresh': () => HarnessQuota[]
  'ollama.status': () => OllamaStatus

  /** Modell/Aufwand für die nächste Nachricht. forHarness ≠ Thread-Harness = vorgemerkt für den Wechsel. */
  'threads.setModel': (threadId: string, model: string | null, effort: string | null, forHarness?: HarnessId) => Thread
  'threads.sessions': (threadId: string) => ThreadSessionInfo[]
}
