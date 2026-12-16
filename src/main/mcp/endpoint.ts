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
  // Eingebauter Browser (src/main/browser). Eigene Rechte-Karten je Website/Formular, daher ohne permission_request erlaubt.
  browserOpen: 'browser_open',
  browserSnapshot: 'browser_snapshot',
  browserClick: 'browser_click',
  browserType: 'browser_type',
  browserScreenshot: 'browser_screenshot',
  browserBack: 'browser_back',
  browserClose: 'browser_close',
  /** App-Steuerung per Bedienungshilfen (Gerüst): nur Status, fordert nichts an. */
  appControlStatus: 'app_control_status',
  /** Für claude --permission-prompt-tool mcp__leitstand__permission_request */
  permissionRequest: 'permission_request'
} as const

export interface McpEndpoint {
  /** Streamable-HTTP-URL inkl. Thread-Bezug, z. B. http://127.0.0.1:51234/mcp?thread=thr_x */
  url: string
  /** Bearer-Token; als Header "Authorization: Bearer <token>" mitschicken. */
  token: string
}

let resolver: ((scope: { projectId: string; threadId?: string }) => McpEndpoint) | null = null

export function setMcpEndpointResolver(fn: typeof resolver): void {
  resolver = fn
}

export function getMcpEndpoint(scope: { projectId: string; threadId?: string }): McpEndpoint {
  if (!resolver) throw new Error('MCP-Server läuft noch nicht')
  return resolver(scope)
}
