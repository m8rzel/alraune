// Werkzeug-Rechte je Connector (MCP-Server des Nutzers) – rein funktional, im Hauptprozess und in der Oberfläche genutzt.
// Gespeichert in den Projekt-Rechten: „immer erlauben“ = Eintrag in allowTools, „ablehnen“ = Eintrag in denyTools,
// „fragen“ = keiner von beiden. Schlüssel: mcp__<connector> (ganzer Connector) oder mcp__<connector>__<werkzeug>.
// Werkzeuggenaue Einträge gehen vor dem Connector-Eintrag.

export type ConnectorToolPolicy = 'ask' | 'allow' | 'deny'

export interface PolicyLists {
  allowTools: string[]
  denyTools?: string[]
}

export const mcpToolKey = (server: string, tool?: string | null): string => (tool ? `mcp__${server}__${tool}` : `mcp__${server}`)

/** mcp__<server>__<werkzeug> → { server, tool }. Connector-Namen enthalten kein „__“ (validateConnector). */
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

/** Wirksame Regel für einen Connector bzw. ein Werkzeug und woher sie kommt. */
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
 * Setzt die Regel für einen Connector (tool = null) oder ein Werkzeug. policy null beim Werkzeug = Eintrag entfernen
 * (erbt dann vom Connector). Liefert die neuen Listen.
 */
export function withConnectorPolicy(lists: PolicyLists, server: string, tool: string | null, policy: ConnectorToolPolicy | null): { allowTools: string[]; denyTools: string[] } {
  const key = mcpToolKey(server, tool)
  const allowTools = lists.allowTools.filter((t) => t !== key)
  const denyTools = (lists.denyTools ?? []).filter((t) => t !== key)
  if (policy === 'allow') allowTools.push(key)
  else if (policy === 'deny') denyTools.push(key)
  return { allowTools, denyTools }
}

/** Werkzeuggenaue Einträge eines Connectors: Werkzeugname → Regel. */
export function toolOverrides(lists: PolicyLists, server: string): Record<string, ConnectorToolPolicy> {
  const out: Record<string, ConnectorToolPolicy> = {}
  const pre = mcpToolKey(server) + '__'
  for (const t of lists.allowTools) if (t.startsWith(pre) && t.length > pre.length) out[t.slice(pre.length)] = 'allow'
  for (const t of lists.denyTools ?? []) if (t.startsWith(pre) && t.length > pre.length) out[t.slice(pre.length)] = 'deny'
  return out
}

/** Regeln je Connector für die Abbildung auf die CLIs. */
export interface ServerPolicy {
  server: ConnectorToolPolicy
  tools: Record<string, ConnectorToolPolicy>
}

export function serverPolicy(lists: PolicyLists | null | undefined, server: string): ServerPolicy {
  if (!lists) return { server: 'ask', tools: {} }
  return { server: connectorPolicy(lists, server).policy, tools: toolOverrides(lists, server) }
}
