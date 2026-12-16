// Brücke für Adapter ohne MCP-Rechte-Werkzeug (OpenCode): Rückfrage über dieselbe Prüfung wie claude --permission-prompt-tool.
// Spätes import(), damit harness/* nicht beim Laden die MCP-/Koordinator-Module nachzieht.
import type { PermissionAnswer } from '../mcp/tools'

export async function askHarnessPermission(
  scope: { projectId: string; threadId: string | null },
  toolName: string,
  input: Record<string, unknown>,
  signal?: AbortSignal
): Promise<PermissionAnswer> {
  const { requestPermission } = await import('../mcp/tools')
  return requestPermission(scope, toolName, input, signal)
}
