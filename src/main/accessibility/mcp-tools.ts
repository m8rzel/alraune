// MCP-Werkzeuge der App-Steuerung (app_list, app_focus, app_ui_tree, app_click, app_type).
// Registrierung in buildThreadMcpServer (mcp/server.ts), analog registerBrowserMcpTools.
// Jede Aktion prüft die Bedienungshilfen-Berechtigung (ohne anzufordern) und zeigt vor der ersten Nutzung einer App eine Rechte-Karte.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { MCP_TOOL_NAMES } from '../mcp/endpoint'
import { ToolError } from '../mcp/tools'
import { AppControlDenied, AppControlToolError, axPress, axTree, axType, focusApp, formatApps, listApps } from './app-control'
import { AxBackendError } from './ax-backend'
import { PRODUCT_NAME } from '@shared/brand'

export interface AppControlToolScope {
  projectId: string | null
  threadId: string | null
}

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
const fail = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }], isError: true })

async function run(fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const expected = err instanceof AppControlDenied || err instanceof AppControlToolError || err instanceof AxBackendError || err instanceof ToolError
    if (!expected) console.error('[app-control] Werkzeugfehler:', err)
    return fail(msg)
  }
}

export function registerAppControlMcpTools(server: McpServer, scope: AppControlToolScope): void {
  if (!scope.projectId) return
  const s = { projectId: scope.projectId, threadId: scope.threadId }
  const app = z.string().min(1).describe('App-Name, Bundle-ID oder PID aus app_list, z. B. "Notizen" oder "com.apple.Notes"')
  const path = z.string().min(1).describe('Pfad eines Elements aus app_ui_tree, z. B. "0/3/1" (Fenster 0) oder "m/2" (Menüleiste)')

  server.registerTool(
    MCP_TOOL_NAMES.appList,
    {
      description:
        `Listet die laufenden Mac-Apps mit Fenstern (Name, Bundle-ID, PID). Braucht die Bedienungshilfen-Berechtigung von ${PRODUCT_NAME}; fehlt sie, kommt eine klare Ablehnung – dann nicht weiter versuchen.`,
      inputSchema: {}
    },
    async () => run(async () => text(formatApps(await listApps(s))))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appFocus,
    {
      description: `Holt eine laufende App nach vorn. Vor der ersten Nutzung einer App fragt ${PRODUCT_NAME} den Nutzer (der Aufruf wartet). Startet keine Apps.`,
      inputSchema: { app }
    },
    async ({ app: a }, extra) => run(async () => text(await focusApp(s, a, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appUiTree,
    {
      description:
        'Liest den Bedienbaum (Fenster und Menüleiste) einer laufenden App: Rolle, Titel, Wert und Pfad je Element. Pfade für app_click/app_type. Mit path nur einen Teilbaum. Passwortfelder zeigen keinen Inhalt.',
      inputSchema: {
        app,
        path: path.optional(),
        max_depth: z.number().int().min(1).max(40).optional().describe('Tiefe (Standard 12)')
      }
    },
    async ({ app: a, path: p, max_depth }, extra) => run(async () => text(await axTree(s, a, { path: p, maxDepth: max_depth }, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appClick,
    {
      description: 'Drückt ein Element (Knopf, Menüpunkt, Checkbox …) über die Bedienungshilfen (AXPress). Danach app_ui_tree neu lesen.',
      inputSchema: { app, path }
    },
    async ({ app: a, path: p }, extra) => run(async () => text(await axPress(s, a, p, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appType,
    {
      description:
        'Tippt Text in ein Eingabefeld einer App (ersetzt den Inhalt, wenn das Feld es erlaubt, sonst per Tastendruck). Ohne path in das fokussierte Feld. In Passwortfelder wird nie getippt.',
      inputSchema: {
        app,
        text: z.string().describe('Einzugebender Text'),
        path: path.optional(),
        submit: z.boolean().optional().describe('Danach Enter drücken')
      }
    },
    async ({ app: a, text: t, path: p, submit }, extra) => run(async () => text(await axType(s, a, t, { path: p, submit: !!submit }, extra.signal)))
  )
}
