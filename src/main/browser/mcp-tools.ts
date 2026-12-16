// MCP-Werkzeuge für Browser-Steuerung und App-Steuerung (Bedienungshilfen).
// Wird in buildThreadMcpServer (mcp/server.ts) für jeden Thread-Bezug aufgerufen.
// Kein Electron-Import hier: das Fenster steckt hinter driver.ts und wird in registerBrowserIpc() gesetzt.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { AppControlDenied, appControlStatus, formatAppControlStatus, NotBuiltError } from '../accessibility/app-control'
import { recordAppControlActivity } from '../accessibility/activity'
import { MCP_TOOL_NAMES } from '../mcp/endpoint'
import { ToolError } from '../mcp/tools'
import { BrowserToolError } from './origins'
import { browserBack, browserClick, browserClose, browserOpen, browserScreenshot, browserSnapshot, browserType } from './service'

export interface BrowserToolScope {
  projectId: string | null
  threadId: string | null
}

/** Werkzeugnamen (Präfix in Claude Code: mcp__leitstand__<name>). */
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
    if (!expected) console.error('[browser] Werkzeugfehler:', err)
    return fail(msg)
  }
}

export function registerBrowserMcpTools(server: McpServer, scope: BrowserToolScope): void {
  if (!scope.projectId) return
  const s = { projectId: scope.projectId, threadId: scope.threadId }
  const ref = z.string().min(1).describe('ref eines Elements aus browser_snapshot, z. B. "e12"')

  server.registerTool(
    BROWSER_TOOL_NAMES.open,
    {
      description:
        'Öffnet eine Adresse im eingebauten Browser-Fenster der App (eigenes Fenster je Thread, der Nutzer sieht es). Vor der ersten Nutzung einer Website fragt die App den Nutzer – der Aufruf wartet auf seine Antwort. Danach browser_snapshot nutzen.',
      inputSchema: { url: z.string().min(1).describe('http(s)-Adresse; "example.com" wird zu https://example.com') }
    },
    async ({ url }, extra) => run(async () => text(await browserOpen(s, url, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.snapshot,
    {
      description: 'Liest die aktuelle Seite: sichtbarer Text und Liste der Bedienelemente mit refs (für browser_click / browser_type). Nach jeder Navigation neu aufrufen.',
      inputSchema: {}
    },
    async () => run(async () => text(await browserSnapshot(s)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.click,
    {
      description: 'Klickt ein Element (ref aus browser_snapshot). Formular-Absenden braucht eine Extra-Bestätigung des Nutzers; der Aufruf wartet darauf.',
      inputSchema: { ref }
    },
    async ({ ref: r }, extra) => run(async () => text(await browserClick(s, r, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.type,
    {
      description:
        'Tippt Text in ein Eingabefeld (ref aus browser_snapshot); bei Auswahllisten wird die passende Option gewählt. In Passwort- und Zahlungsfelder wird nie getippt. Anmeldeformulare und submit=true brauchen eine Extra-Bestätigung des Nutzers.',
      inputSchema: {
        ref,
        text: z.string().describe('Einzugebender Text; ersetzt den bisherigen Inhalt'),
        submit: z.boolean().optional().describe('Danach Enter drücken (sendet meist das Formular ab)')
      }
    },
    async ({ ref: r, text: t, submit }, extra) => run(async () => text(await browserType(s, r, t, { submit: !!submit }, extra.signal)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.screenshot,
    { description: 'Bildschirmfoto des sichtbaren Seitenbereichs (PNG, höchstens 1024 px breit).', inputSchema: {} },
    async () =>
      run(async () => {
        const r = await browserScreenshot(s)
        return { content: [{ type: 'image', data: r.pngBase64, mimeType: 'image/png' }, { type: 'text', text: r.text }] }
      })
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.back,
    { description: 'Eine Seite zurück im Verlauf des Browser-Fensters.', inputSchema: {} },
    async () => run(async () => text(await browserBack(s)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.close,
    { description: 'Schließt das Browser-Fenster dieses Threads. Einmal-Erlaubnisse für Websites verfallen damit.', inputSchema: {} },
    async () => run(() => text(browserClose(s)))
  )

  server.registerTool(
    BROWSER_TOOL_NAMES.appControlStatus,
    {
      description:
        'Sagt, ob die App-Steuerung per macOS-Bedienungshilfen bereit ist und was fehlt. Fordert keine Berechtigung an und ändert keine Einstellungen. Die Aktionen sind app_list, app_focus, app_ui_tree, app_click, app_type.',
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
