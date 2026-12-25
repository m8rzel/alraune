// Contract: address of the local Leitstand MCP server for a harness.
// Set by the MCP module (src/main/mcp/server.ts) as soon as the server is running.
// The server name in MCP configurations is always "leitstand"; for tool names see MCP_TOOL_NAMES.

export const MCP_SERVER_NAME = 'leitstand'

/** Tools every harness sees in the thread (prefix in Claude Code: mcp__leitstand__<name>). */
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
  /** Live page: manifest with connector capabilities (src/main/runtime). */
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
  /** 3D models: a part built from code (src/main/cad) */
  modelGuide: 'model_guide',
  modelCreate: 'model_create',
  modelUpdate: 'model_update',
  modelRead: 'model_read',
  modelCheck: 'model_check',
  modelScenes: 'model_scenes',
  modelLoads: 'model_loads',
  modelSteps: 'model_steps',
  resultAttach: 'result_attach',
  messageReact: 'message_react',
  messageUnreact: 'message_unreact',
  // Built-in browser (src/main/browser). Own permission cards per website/form, hence allowed without permission_request.
  browserOpen: 'browser_open',
  browserSnapshot: 'browser_snapshot',
  browserClick: 'browser_click',
  browserType: 'browser_type',
  browserScreenshot: 'browser_screenshot',
  browserBack: 'browser_back',
  browserClose: 'browser_close',
  /** App control via accessibility: status, never requests the permission. */
  appControlStatus: 'app_control_status',
  /** App control (src/main/accessibility): own permission card per app, hence allowed without permission_request. */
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
  /** Scheduled tasks in Alraune's scheduler (src/main/hub/schedule-tools.ts). */
  scheduleCreate: 'schedule_create',
  scheduleList: 'schedule_list',
  scheduleDelete: 'schedule_delete',
  /** Only in chats started with "Set up with agent" (src/main/hub/connector-setup.ts). */
  connectorSetupStatus: 'connector_setup_status',
  connectorSetupSave: 'connector_setup_save',
  connectorSetupSignIn: 'connector_setup_sign_in',
  /** For claude --permission-prompt-tool mcp__leitstand__permission_request */
  permissionRequest: 'permission_request'
} as const

/**
 * Tools Claude Code sees immediately instead of only via ToolSearch (_meta "anthropic/alwaysLoad"). Without this all
 * MCP tools are behind the tool search, and an agent builds e.g. a design as loose HTML files because it
 * never loaded artifact_publish. Deliberately small: every immediately loaded tool costs context.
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
  'model_create',
  'result_attach',
  // Immediately visible so that "every 10 minutes …" ends up here and not in the harness's CronCreate
  'schedule_create',
  // Exist only in setup chats, so they cost nothing elsewhere
  'connector_setup_status',
  'connector_setup_save',
  'connector_setup_sign_in',
  'thread_start',
  'thread_message',
  'thread_list'
])

/** _meta with which a tool is loaded in Claude Code without ToolSearch (other clients ignore the key). */
export const UPFRONT_META = { 'anthropic/alwaysLoad': true } as const

/**
 * Claude Code's own schedule tools, which are blocked with the Leitstand MCP: their schedules only run while the
 * process lives and don't appear anywhere in Alraune. Instead schedule_create (scheduler, Library › Scheduled tasks).
 */
export const HARNESS_CRON_TOOLS = ['CronCreate', 'CronDelete', 'CronList', 'ScheduleWakeup'] as const

/** Tools in coordinator scope (?role=coordinator); implementation in src/main/coordinator/tools.ts. Deliberately without tools that write whole pages (artifact_publish, design_create …): threads do that, so the project chat stays free. */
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
  'artifact_export',
  'result_attach',
  'design_read',
  'design_update',
  'design_comments',
  'design_resolve_comment',
  'design_reply_comment',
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
  /** Streamable HTTP URL including thread scope, e.g. http://127.0.0.1:51234/mcp?thread=thr_x */
  url: string
  /** Bearer token; send as header "Authorization: Bearer <token>". */
  token: string
}

/**
 * Scope of an MCP connection: a thread (thread tools) or the coordinator of a project
 * (role 'coordinator': coordinator tools like thread_start, routing_rule_save). The token is bound to the scope.
 */
export interface McpEndpointScope {
  projectId: string
  threadId?: string
  role?: 'thread' | 'coordinator'
}

let resolver: ((scope: McpEndpointScope) => McpEndpoint) | null = null

/**
 * Reserved thread IDs (new chat, process already prewarmed, thread not yet created) → project.
 * The CLI connects to the MCP server at startup; without the reservation it would reject the unknown thread.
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

/** Proxy address of a connector for the same scope as the MCP address (same token, see connector-proxy.ts). */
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
