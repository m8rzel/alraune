// Uniform interface for all harnesses (Claude Code, Codex, Gemini CLI, OpenCode).
// An adapter starts the official CLI headless in the work folder and translates
// its output into HarnessEvents. The ThreadManager turns these into messages, status and checklists.
import type { McpServerSpec } from '@shared/api/hub'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { t as tr } from '@shared/i18n'
import type { RunAccount } from './accounts'

/**
 * Where a thread runs: locally, in a Docker container on this Mac or via SSH (e.g. over Tailscale)
 * on another machine. 'cloud' is reserved and is rejected.
 */
export interface WorkLocation {
  kind: 'local' | 'docker' | 'ssh' | 'cloud'
  /** Work folder at the location (local and Docker: absolute path on this Mac, the same in the container via bind mount; ssh: path on the target). */
  cwd: string
  /** ssh: host (alias from ~/.ssh/config or Tailscale name), docker: container name, cloud: environment ID. */
  host?: string
}

export interface HarnessRunInput {
  /** Thread ID; for the coordinator a pseudo ID (coordinator:<projectId>). */
  threadId: string
  projectId: string
  location: WorkLocation
  /** The task or the user's new message. */
  prompt: string
  /** Additional system context: project instructions, goal, memory, routing reasoning. */
  systemContext: string
  /** Short rules that also go along when resuming, for harnesses that only get systemContext at the start of a session (Codex, Gemini). */
  resumeContext?: string
  model?: string | null
  effort?: string | null
  /** Resume the previous session (e.g. claude --resume). */
  resumeSessionId?: string | null
  /** MCP connection to Leitstand (shared tools). */
  mcp: { url: string; token: string }
  /** The user's own MCP servers (connectors), apply to all harnesses. Each adapter maps them to its configuration. */
  extraMcp?: McpServerSpec[]
  /** Skills of the Leitstand library (local only): Claude Code loads them natively, the others get them in the system context. */
  skills?: { name: string; description: string; dir: string }[]
  /** Claude plugins of the Leitstand library (Claude Code only, local only): folders for --plugin-dir. */
  plugins?: { id: string; dir: string }[]
  /** Plugin IDs managed by Leitstand: their version from the Claude configuration is disabled for the run. */
  managedPlugins?: string[]
  /** For device switch/tests: different environment variables. */
  env?: Record<string, string>
  /** Additional account of the user (see accounts.ts), local runs only; missing = main account. */
  account?: RunAccount
  /**
   * Incognito chat: folder the CLI gets as its own HOME so it finds no user configuration. Only the
   * Grok adapter evaluates it; Claude Code and Codex disable the user's MCP servers and plugins via arguments.
   */
  isolatedHome?: string
  /**
   * 'coordinator': run of the project coordinator. It only reads (no file changes, no commands) and works
   * exclusively via the Leitstand tools in input.mcp. Each adapter maps this as well as its CLI allows.
   */
  role?: 'thread' | 'coordinator'
}

export const isCoordinatorRun = (input: Pick<HarnessRunInput, 'role'>): boolean => input.role === 'coordinator'

/** Image from a tool result, raw as delivered by the CLI (Base64). Checked and stored in the thread manager. */
export interface ToolImage {
  /** Stated type (image/png …); the file header is authoritative when storing */
  mediaType: string
  /** Base64 without data: prefix */
  data: string
}

/** Common event format of all harnesses. */
export type HarnessEvent =
  | { type: 'session'; sessionId: string }
  | { type: 'text'; text: string; /** true = intermediate state that is replaced by a later text event */ partial?: boolean }
  | { type: 'tool_use'; id: string; name: string; input: unknown; summary: string }
  /** A step of a subagent is done: not shown, but a build of it gives back its place (load/heavy-commands.ts). */
  | { type: 'subagent_step_done'; id: string }
  | { type: 'tool_result'; id: string; output: string; isError?: boolean; /** Images from the result (e.g. screenshot tool of an MCP server), only if present. */ images?: ToolImage[] }
  | { type: 'file_changed'; path: string }
  | { type: 'question'; text: string }
  | { type: 'result'; text: string; costUsd?: number; durationMs?: number; isError?: boolean; /** Tokens of this run, only if the CLI reports them. */ inputTokens?: number; outputTokens?: number }
  | { type: 'error'; message: string }
  | { type: 'limit'; message: string; resetsAt?: string }
  /** The CLI retries a failed API request (e.g. no network); intermediate state only, not an error. */
  | { type: 'retry'; attempt: number; maxRetries?: number; delayMs?: number; error?: string }
  /**
   * A message injected via run.inject() has reached the running CLI (in injection order).
   * Claude Code: acknowledgement via --replay-user-messages or user_message_uuids in the result.
   */
  | { type: 'input_ack' }
  /** killed: ended from outside by SIGTERM/SIGINT/SIGHUP (not by Alraune itself) – an interruption, not a failure. */
  | { type: 'exit'; code: number | null; killed?: boolean }

export interface HarnessRun {
  /** Events in order; ends after 'exit'. */
  events: AsyncIterable<HarnessEvent>
  /** Abort the running execution (SIGINT, then SIGTERM). */
  stop(): Promise<void>
  /** Process ID, if available. */
  pid?: number
  /** Only for prewarmed runs: writes the task to stdin and closes it. */
  send?(text: string): void
  /** Only for prewarmed runs: is the process still running? */
  alive?(): boolean
  /**
   * Only for runs with an open input stream (Claude Code, stream-json): injects another user message into the
   * running process. false = not possible (anymore), e.g. because the input stream is already closed after the result.
   */
  inject?(text: string): boolean
}

/**
 * How a message reaches a running run:
 * - 'stream': in the running process via run.inject() (the CLI reads it after the current tool step)
 * - 'after_step': interrupt after the current tool step and resume the session with the message
 * - 'end' (or missing): only after the whole turn as a new run
 */
export type MidRunInput = 'stream' | 'after_step' | 'end'

/** Short, memoryless answer without tools (live pages, ability ask) – only on this Mac */
export interface SampleInput {
  prompt: string
  system: string
  model?: string | null
  account?: RunAccount
}

export interface HarnessAdapter {
  id: HarnessId
  /**
   * Optional: only if the CLI is guaranteed to run without tools, without MCP and without a stored session. Returns
   * text (partial = increment) and result events; the answer is the text of the result event.
   */
  sample?(input: SampleInput): HarnessRun
  /** Delivery during a run (see MidRunInput); missing = 'end'. Documented per harness in docs/ARCHITECTURE.md. */
  midRunInput?: MidRunInput
  /** Is the CLI installed and signed in? Must not install anything or log in. account: state of an additional account. */
  detect(account?: RunAccount): Promise<HarnessInfo>
  /**
   * Starts a run. For follow-up messages start() is called again with resumeSessionId
   * (send = new run with --resume). Adapters with a persistent server (OpenCode) may keep
   * a session open internally.
   */
  start(input: HarnessRunInput): HarnessRun
  /**
   * Optional: start the process for the next message already (load hooks, MCP, session), the task comes later.
   * start() with otherwise identical inputs takes it over, otherwise it is discarded. prompt is ignored.
   */
  prewarm?(input: HarnessRunInput): void
  /** End prewarmed processes: one thread or all. */
  discardWarm?(threadId?: string): Promise<void>
  /** Number of prewarmed processes. */
  warmCount?(): number
  /** Is a prewarmed process running for this thread? */
  isWarm?(threadId: string): boolean
}

/** Allowed characters for SSH hosts and container names (no leading "-", so nothing is read as an option). */
export const HOST_RE = /^[A-Za-z0-9_][A-Za-z0-9_.@:%+-]*$/

/**
 * Work location from Project.location ('local' | 'docker:<container>' | 'ssh:<host>' | 'cloud:<environment>').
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

/** Does this location work? Local, Docker and SSH yes; cloud not yet. */
export function isLocationSupported(loc: WorkLocation): boolean {
  return loc.kind === 'local' || loc.kind === 'docker' || loc.kind === 'ssh'
}

/** Throws UnsupportedLocationError for locations that don't work (yet). */
export function assertLocationSupported(loc: WorkLocation): void {
  if (!isLocationSupported(loc)) throw new UnsupportedLocationError(loc)
}

export class UnsupportedLocationError extends Error {
  constructor(loc: WorkLocation) {
    super(tr('Work location “{location}” is not supported yet – threads run locally, in Docker or via SSH.', { location: `${loc.kind}${loc.host ? ':' + loc.host : ''}` }))
  }
}

/** Coordinator: only connectors via Leitstand's proxy (web, path /connector/) – second safeguard next to coordinatorConnectors. */
export function coordinatorExtraMcp(input: HarnessRunInput): HarnessRunInput['extraMcp'] {
  const origin = (u: string) => {
    try {
      return new URL(u).origin
    } catch {
      return null
    }
  }
  const own = input.mcp?.url ? origin(input.mcp.url) : null
  // Only Leitstand's own endpoint (same origin as mcp.url) with path /connector/<id>
  return (input.extraMcp ?? []).filter((c) => c.transport === 'http' && !!c.url && !!own && origin(c.url) === own && /\/connector\/[A-Za-z0-9_-]+(\?|$)/.test(c.url))
}
