// MCP tools for browser control and app control (accessibility).
// Called in buildThreadMcpServer (mcp/server.ts) for every thread context.
// No Electron import here: the window sits behind driver.ts and is set in registerBrowserIpc().
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { AppControlDenied, appControlStatus, formatAppControlStatus, NotBuiltError } from '../accessibility/app-control'
import { recordAppControlActivity } from '../accessibility/activity'
import { MCP_TOOL_NAMES } from '../mcp/endpoint'
import { ToolError } from '../mcp/tools'
import { getConnectorSetup } from '../hub/connector-setup-state'
import { BrowserToolError } from './origins'
import { maskSecrets } from './secret-mask'
import { browserBack, browserClick, browserClose, browserOpen, browserScreenshot, browserSnapshot, browserType, windowKeyOf } from './service'
import { whileUsingTab } from './tab-cleanup'

export interface BrowserToolScope {
  projectId: string | null
  threadId: string | null
}

/** Tool names (prefix in Claude Code: mcp__leitstand__<name>). */
export const BROWSER_TOOL_NAMES = {
  open: MCP_TOOL_NAMES.browserOpen,
  snapshot: MCP_TOOL_NAMES.browserSnapshot,
  click: MCP_TOOL_NAMES.browserClick,
  type: MCP_TOOL_NAMES.browserType,
  screenshot: MCP_TOOL_NAMES.browserScreenshot,
  back: MCP_TOOL_NAMES.browserBack,
  close: MCP_TOOL_NAMES.browserClose,
  appControlStatus: MCP_TOOL_NAMES.appControlStatus
} as const

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
const fail = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }], isError: true })

async function run(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    const expected = err instanceof BrowserToolError || err instanceof ToolError || err instanceof NotBuiltError || err instanceof AppControlDenied
    if (!expected) console.error('[browser] Tool error:', err)
    return fail(msg)
  }
}

export function registerBrowserMcpTools(server: McpServer, scope: BrowserToolScope): void {
  if (!scope.projectId) return
  const s = { projectId: scope.projectId, threadId: scope.threadId }
  // As long as a browser tool runs, the tab cleanup leaves the tab alone
  const use = (fn: () => Promise<CallToolResult> | CallToolResult) => run(() => whileUsingTab(windowKeyOf(s), fn))
  // Setup chat for a connector: keys on provider pages never reach the agent, it gets placeholders
  const setup = !!getConnectorSetup(s.threadId)
  const page = (out: string) => text(setup ? maskSecrets(s.threadId!, out).text : out)
  const ref = z.string().min(1).describe('ref of an element from browser_snapshot, e.g. "e12"')

  server.registerTool(
    BROWSER_TOOL_NAMES.open,
    {
      description:
        'Opens an address in the app\'s built-in browser window (one window per thread; the user sees it). Before a website is used for the first time, the app may ask the user (depending on their settings); the call then waits for the answer. Use browser_snapshot afterwards.',
      inputSchema: { url: z.string().min(1).describe('http(s) address; "example.com" becomes https://example.com') }
    },
    async ({ url }, extra) => use(async () => page(await browserOpen(s, url, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.snapshot,
    {
      description: 'Reads the current page: visible text and a list of controls with refs (for browser_click / browser_type). Call it again after every navigation.',
      inputSchema: {}
    },
    async () => use(async () => page(await browserSnapshot(s, { fullFields: setup })))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.click,
    {
      description: 'Clicks an element (ref from browser_snapshot). Submitting a form may need an extra confirmation from the user (depending on their settings); the call waits for it.',
      inputSchema: { ref }
    },
    async ({ ref: r }, extra) => use(async () => page(await browserClick(s, r, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.type,
    {
      description:
        'Types text into an input field (ref from browser_snapshot); for select lists the matching option is chosen. Never types into password or payment fields. Sign-in forms and submit=true may need an extra confirmation from the user (depending on their settings).',
      inputSchema: {
        ref,
        text: z.string().describe('Text to enter; replaces the current content'),
        submit: z.boolean().optional().describe('Press Enter afterwards (usually submits the form)')
      }
    },
    async ({ ref: r, text: t, submit }, extra) => use(async () => page(await browserType(s, r, t, { submit: !!submit }, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.screenshot,
    { description: 'Screenshot of the visible part of the page (PNG, at most 1024 px wide).', inputSchema: {} },
    async () =>
      use(async () => {
        if (setup && maskSecrets(s.threadId!, await browserSnapshot(s, { fullFields: true })).count)
          throw new BrowserToolError('No screenshot: the page may be showing a key. Use browser_snapshot, which replaces keys with placeholders.')
        const r = await browserScreenshot(s)
        return { content: [{ type: 'image', data: r.pngBase64, mimeType: 'image/png' }, { type: 'text', text: r.text }] }
      })
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.back,
    { description: 'Goes back one page in the browser window\'s history.', inputSchema: {} },
    async () => use(async () => page(await browserBack(s)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.close,
    { description: 'Closes this thread\'s browser window or tab. Call it as soon as you no longer need the page, unless the user should look at it or continue there. One-time website permissions expire with it.', inputSchema: {} },
    async () => use(() => text(browserClose(s)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.appControlStatus,
    {
      description:
        'Tells whether app control via macOS Accessibility is ready and what is missing. Does not request any permission and does not change settings. The actions are app_list, app_focus, app_ui_tree, app_click, app_type.',
      inputSchema: {}
    },
    async () =>
      run(() => {
        const st = appControlStatus()
        recordAppControlActivity(s, st)
        return text(formatAppControlStatus(st))
      })
  )
}
