// Tool permissions per connector (the user's MCP servers) – purely functional, used in the main process and in the UI.
// Stored in the project permissions: "always allow" = entry in allowTools, "deny" = entry in denyTools,
// "ask" = neither. Key: mcp__<connector> (whole connector) or mcp__<connector>__<tool>.
// Tool-specific entries take precedence over the connector entry.

export type ConnectorToolPolicy = 'ask' | 'allow' | 'deny'

export interface PolicyLists {
  allowTools: string[]
  denyTools?: string[]
}

export const mcpToolKey = (server: string, tool?: string | null): string => (tool ? `mcp__${server}__${tool}` : `mcp__${server}`)

/** mcp__<server>__<tool> → { server, tool }. Connector names contain no "__" (validateConnector). */
export function splitMcpToolName(name: string): { server: string; tool: string | null } | null {
  if (!name.startsWith('mcp__')) return null
  const rest = name.slice(5)
  const i = rest.indexOf('__')
  if (i === 0) return null
  if (i < 0) return rest ? { server: rest, tool: null } : null
  return { server: rest.slice(0, i), tool: rest.slice(i + 2) || null }
}

function listed(lists: PolicyLists, key: string): ConnectorToolPolicy | null {
  if ((lists.denyTools ?? []).includes(key)) return 'deny'
  if (lists.allowTools.includes(key)) return 'allow'
  return null
}

/** Effective rule for a connector or a tool and where it comes from. */
export function connectorPolicy(lists: PolicyLists, server: string, tool?: string | null): { policy: ConnectorToolPolicy; source: 'tool' | 'server' | 'default' } {
  if (tool) {
    const t = listed(lists, mcpToolKey(server, tool))
    if (t) return { policy: t, source: 'tool' }
  }
  const s = listed(lists, mcpToolKey(server))
  if (s) return { policy: s, source: 'server' }
  return { policy: 'ask', source: 'default' }
}

/**
 * Sets the rule for a connector (tool = null) or a tool. policy null for a tool = remove the entry
 * (it then inherits from the connector). Returns the new lists.
 */
export function withConnectorPolicy(lists: PolicyLists, server: string, tool: string | null, policy: ConnectorToolPolicy | null): { allowTools: string[]; denyTools: string[] } {
  const key = mcpToolKey(server, tool)
  const allowTools = lists.allowTools.filter((t) => t !== key)
  const denyTools = (lists.denyTools ?? []).filter((t) => t !== key)
  if (policy === 'allow') allowTools.push(key)
  else if (policy === 'deny') denyTools.push(key)
  return { allowTools, denyTools }
}

/** Tool-specific entries of a connector: tool name → rule. */
export function toolOverrides(lists: PolicyLists, server: string): Record<string, ConnectorToolPolicy> {
  const out: Record<string, ConnectorToolPolicy> = {}
  const pre = mcpToolKey(server) + '__'
  for (const t of lists.allowTools) if (t.startsWith(pre) && t.length > pre.length) out[t.slice(pre.length)] = 'allow'
  for (const t of lists.denyTools ?? []) if (t.startsWith(pre) && t.length > pre.length) out[t.slice(pre.length)] = 'deny'
  return out
}

/** Rules per connector for mapping onto the CLIs. */
export interface ServerPolicy {
  server: ConnectorToolPolicy
  tools: Record<string, ConnectorToolPolicy>
}

export function serverPolicy(lists: PolicyLists | null | undefined, server: string): ServerPolicy {
  if (!lists) return { server: 'ask', tools: {} }
  return { server: connectorPolicy(lists, server).policy, tools: toolOverrides(lists, server) }
}
