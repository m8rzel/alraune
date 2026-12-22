// Vertrag: Adresse des lokalen Leitstand-MCP-Servers für eine Harness.
// Wird vom MCP-Modul (src/main/mcp/server.ts) gesetzt, sobald der Server läuft.
// Der Servername in MCP-Konfigurationen ist immer "leitstand"; Werkzeugnamen siehe MCP_TOOL_NAMES.

export const MCP_SERVER_NAME = 'leitstand'

/** Werkzeuge, die jede Harness im Thread sieht (Präfix in Claude Code: mcp__leitstand__<name>). */
export const MCP_TOOL_NAMES = {
  checklistSet: 'checklist_set',
  memoryRead: 'memory_read',
  memoryWrite: 'memory_write',
  decisionRequest: 'decision_request',
  messageCoordinator: 'message_coordinator',
  artifactPublish: 'artifact_publish',
  artifactList: 'artifact_list',
  artifactRead: 'artifact_read',
  artifactUpdate: 'artifact_update',
  artifactExport: 'artifact_export',
  /** Live-Seite: Manifest mit Connector-Fähigkeiten (src/main/runtime). */
  artifactDeclare: 'artifact_declare',
  designCreate: 'design_create',
  designRead: 'design_read',
  designSetBoard: 'design_set_board',
  designAddBoard: 'design_add_board',
  designUpdate: 'design_update',
  designComments: 'design_comments',
  designResolveComment: 'design_resolve_comment',
  designReplyComment: 'design_reply_comment',
  whiteboardCreate: 'whiteboard_create',
  whiteboardRead: 'whiteboard_read',
  whiteboardEdit: 'whiteboard_edit',
  resultAttach: 'result_attach',
  messageReact: 'message_react',
  messageUnreact: 'message_unreact',
  // Eingebauter Browser (src/main/browser). Eigene Rechte-Karten je Website/Formular, daher ohne permission_request erlaubt.
  browserOpen: 'browser_open',
  browserSnapshot: 'browser_snapshot',
  browserClick: 'browser_click',
  browserType: 'browser_type',
  browserScreenshot: 'browser_screenshot',
  browserBack: 'browser_back',
  browserClose: 'browser_close',
  /** App-Steuerung per Bedienungshilfen: Status, fordert die Berechtigung nie an. */
  appControlStatus: 'app_control_status',
  /** App-Steuerung (src/main/accessibility): eigene Rechte-Karte je App, daher ohne permission_request erlaubt. */
  appList: 'app_list',
  appFocus: 'app_focus',
  appUiTree: 'app_ui_tree',
  appClick: 'app_click',
  appType: 'app_type',
  /** iPhone simulator (only macOS) and Android emulator (src/main/simulator), for local projects. Own card per device; sim_run/sim_open_url ask the project permissions themselves. */
  simDevices: 'sim_devices',
  simOpen: 'sim_open',
  simRun: 'sim_run',
  simSnapshot: 'sim_snapshot',
  simTap: 'sim_tap',
  simSwipe: 'sim_swipe',
  simType: 'sim_type',
  simButton: 'sim_button',
  simScreenshot: 'sim_screenshot',
  simLogs: 'sim_logs',
  simOpenUrl: 'sim_open_url',
  simClose: 'sim_close',
  /** Geplante Aufgaben im Planer von Alraune (src/main/hub/schedule-tools.ts). */
  scheduleCreate: 'schedule_create',
  scheduleList: 'schedule_list',
  scheduleDelete: 'schedule_delete',
  /** Für claude --permission-prompt-tool mcp__leitstand__permission_request */
  permissionRequest: 'permission_request'
} as const

/**
 * Werkzeuge, die Claude Code sofort sieht statt erst über ToolSearch (_meta "anthropic/alwaysLoad"). Ohne das stehen alle
 * MCP-Werkzeuge hinter der Werkzeugsuche, und ein Agent baut z. B. ein Design als lose HTML-Dateien, weil er
 * artifact_publish nie geladen hat. Bewusst klein: jedes sofort geladene Werkzeug kostet Kontext.
 */
export const MCP_UPFRONT_TOOLS: ReadonlySet<string> = new Set([
  'checklist_set',
  'decision_request',
  'message_coordinator',
  'artifact_publish',
  'artifact_list',
  'artifact_update',
  'design_create',
  'design_add_board',
  'design_set_board',
  'whiteboard_create',
  'result_attach',
  // Sofort sichtbar, damit „alle 10 Minuten …“ hier landet und nicht im CronCreate der Harness
  'schedule_create',
  'thread_start',
  'thread_message',
  'thread_list'
])

/** _meta, mit dem ein Werkzeug in Claude Code ohne ToolSearch geladen wird (andere Clients ignorieren den Schlüssel). */
export const UPFRONT_META = { 'anthropic/alwaysLoad': true } as const

/**
 * Zeitplan-Werkzeuge von Claude Code selbst, die mit Leitstand-MCP gesperrt sind: ihre Zeitpläne laufen nur, solange der
 * Prozess lebt, und tauchen in Alraune nirgends auf. Stattdessen schedule_create (Planer, Bibliothek › Geplante Aufgaben).
 */
export const HARNESS_CRON_TOOLS = ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'] as const

/** Werkzeuge im Koordinator-Bezug (?role=coordinator); Umsetzung in src/main/coordinator/tools.ts. */
export const COORDINATOR_MCP_TOOL_NAMES = [
  'thread_start',
  'thread_message',
  'thread_list',
  'thread_stop',
  'thread_resume',
  'thread_rename',
  'thread_merge',
  'thread_discard',
  'decision_request',
  'memory_read',
  'memory_write',
  'checklist_set',
  'artifact_list',
  'artifact_read',
  'artifact_publish',
  'artifact_update',
  'artifact_export',
  'artifact_declare',
  'design_create',
  'design_read',
  'design_set_board',
  'design_add_board',
  'design_update',
  'design_comments',
  'design_resolve_comment',
  'design_reply_comment',
  'whiteboard_create',
  'whiteboard_read',
  'whiteboard_edit',
  'message_react',
  'message_unreact',
  'routing_resolve',
  'routing_rule_save',
  'routing_suggest',
  'routing_feedback',
  'handoff_start',
  'schedule_create',
  'schedule_list',
  'schedule_delete'
] as const

export interface McpEndpoint {
  /** Streamable-HTTP-URL inkl. Thread-Bezug, z. B. http://127.0.0.1:51234/mcp?thread=thr_x */
  url: string
  /** Bearer-Token; als Header "Authorization: Bearer <token>" mitschicken. */
  token: string
}

/**
 * Bezug einer MCP-Anbindung: ein Thread (Thread-Werkzeuge) oder der Koordinator eines Projekts
 * (role 'coordinator': Koordinator-Werkzeuge wie thread_start, routing_rule_save). Das Token ist an den Bezug gebunden.
 */
export interface McpEndpointScope {
  projectId: string
  threadId?: string
  role?: 'thread' | 'coordinator'
}

let resolver: ((scope: McpEndpointScope) => McpEndpoint) | null = null

/**
 * Vorgemerkte Thread-IDs (neuer Chat, Prozess schon vorgewärmt, Thread noch nicht angelegt) → Projekt.
 * Die CLI verbindet sich beim Start mit dem MCP-Server; ohne Vormerkung würde er den unbekannten Thread ablehnen.
 */
const reservedThreads = new Map<string, string>()
export function reserveMcpThread(threadId: string, projectId: string): void {
  reservedThreads.set(threadId, projectId)
}
export function releaseMcpThread(threadId: string): void {
  reservedThreads.delete(threadId)
}
export function reservedMcpThreadProject(threadId: string): string | null {
  return reservedThreads.get(threadId) ?? null
}

/** Proxy-Adresse eines Connectors zum selben Bezug wie die MCP-Adresse (gleicher Token, siehe connector-proxy.ts). */
export function connectorProxyUrl(mcpUrl: string, connectorId: string): string {
  const u = new URL(mcpUrl)
  u.pathname = u.pathname.replace(/\/mcp$/, `/connector/${encodeURIComponent(connectorId)}`)
  return u.toString()
}

export function setMcpEndpointResolver(fn: typeof resolver): void {
  resolver = fn
}

export function getMcpEndpoint(scope: McpEndpointScope): McpEndpoint {
  if (!resolver) throw new Error('MCP server is not running yet')
  return resolver(scope)
}
