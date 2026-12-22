// MCP tools of app control (app_list, app_focus, app_ui_tree, app_click, app_type).
// Registered in buildThreadMcpServer (mcp/server.ts), analogous to registerBrowserMcpTools.
// Every action checks the accessibility permission (without requesting it) and shows a permission card before an app is used for the first time.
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
  const app = z.string().min(1).describe('App name, bundle ID or PID from app_list, e.g. "Notes" or "com.apple.Notes"')
  const path = z.string().min(1).describe('Path of an element from app_ui_tree, e.g. "0/3/1" (window 0) or "m/2" (menu bar)')

  server.registerTool(
    MCP_TOOL_NAMES.appList,
    {
      description:
        `Lists the running Mac apps with windows (name, bundle ID, PID). Needs the Accessibility permission for ${PRODUCT_NAME}; without it you get a clear refusal – then stop trying.`,
      inputSchema: {}
    },
    async () => run(async () => text(formatApps(await listApps(s))))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appFocus,
    {
      description: `Brings a running app to the front. Before an app is used for the first time, ${PRODUCT_NAME} asks the user (the call waits). Does not launch apps.`,
      inputSchema: { app }
    },
    async ({ app: a }, extra) => run(async () => text(await focusApp(s, a, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appUiTree,
    {
      description:
        'Reads the UI tree (windows and menu bar) of a running app: role, title, value and path of each element. Paths are for app_click/app_type. With path, only a subtree. Password fields show no content.',
      inputSchema: {
        app,
        path: path.optional(),
        max_depth: z.number().int().min(1).max(40).optional().describe('Depth (default 12)')
      }
    },
    async ({ app: a, path: p, max_depth }, extra) => run(async () => text(await axTree(s, a, { path: p, maxDepth: max_depth }, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appClick,
    {
      description: 'Presses an element (button, menu item, checkbox …) via Accessibility (AXPress). Read app_ui_tree again afterwards.',
      inputSchema: { app, path }
    },
    async ({ app: a, path: p }, extra) => run(async () => text(await axPress(s, a, p, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.appType,
    {
      description:
        'Types text into an input field of an app (replaces the content if the field allows it, otherwise via key presses). Without path, into the focused field. Never types into password fields.',
      inputSchema: {
        app,
        text: z.string().describe('Text to type'),
        path: path.optional(),
        submit: z.boolean().optional().describe('Press Enter afterwards')
      }
    },
    async ({ app: a, text: t, path: p, submit }, extra) => run(async () => text(await axType(s, a, t, { path: p, submit: !!submit }, extra.signal)))
  )
}
