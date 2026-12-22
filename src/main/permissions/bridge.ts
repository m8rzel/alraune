// Bridge for adapters without an MCP permission tool (OpenCode): prompt via the same check as claude --permission-prompt-tool.
// Late import() so harness/* doesn't pull in the MCP/coordinator modules on load.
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
