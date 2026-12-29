// MCP tools sim_* for threads (registered in buildThreadMcpServer, mcp/server.ts), modelled on browser/mcp-tools.ts.
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import { MCP_TOOL_NAMES as T } from '../mcp/endpoint'
import { ToolError } from '../mcp/tools'
import { SimError } from './driver'
import * as sim from './service'

const text = (s: string): CallToolResult => ({ content: [{ type: 'text', text: s }] })

async function run(fn: () => Promise<string | CallToolResult>): Promise<CallToolResult> {
  try {
    const r = await fn()
    return typeof r === 'string' ? text(r) : r
  } catch (err) {
    if (!(err instanceof SimError) && !(err instanceof ToolError)) console.error('[simulator] Tool error:', err)
    return { ...text(err instanceof Error ? err.message : String(err)), isError: true }
  }
}

export function registerSimulatorMcpTools(server: McpServer, scope: { projectId: string | null; threadId: string | null }): void {
  // One device per thread, so there is nothing to offer without a thread. "Network: deny" is reported per call.
  if (!scope.projectId || !scope.threadId || !sim.simulatorToolsAvailable(scope.projectId)) return
  const s = { projectId: scope.projectId, threadId: scope.threadId }
  const ref = z.string().regex(/^e\d+$/).describe('ref of an element from sim_snapshot, e.g. "e12"')
  const point = z.object({ x: z.number(), y: z.number() }).describe('Point in device points, origin top left')

  server.registerTool(T.simDevices, { description: 'Lists the iPhone and iPad simulators and the Android emulators of this computer with their state, and says what is missing for a platform that is not set up.', inputSchema: {} }, async () => run(() => sim.agentDevices(s)))

  server.registerTool(
    T.simOpen,
    {
      description: 'Opens an iPhone simulator or Android emulator for this thread (one per thread) and shows it to the user next to the chat; starts it if necessary. Before a device is used for the first time, the user may be asked (depending on their settings; always for a device started outside the app); the call then waits for the answer.',
      inputSchema: {
        device: z.string().optional().describe('Name or id from sim_devices; without it, a free phone is chosen'),
        platform: z.enum(['ios', 'android']).optional().describe('For which system a device is needed. Without device and platform: an iPhone if there is one, otherwise Android')
      }
    },
    async ({ device, platform }, extra) => run(() => sim.agentOpen(s, device, extra.signal, platform))
  )

  server.registerTool(
    T.simRun,
    {
      description: 'Installs a finished simulator build on the open device and starts it (a running copy is restarted). Does not build: do that in the shell first, e.g. xcodebuild -sdk iphonesimulator -derivedDataPath build, or ./gradlew assembleDebug for Android.',
      inputSchema: { app: z.string().min(1).describe('Path of the .app folder (iPhone) or the .apk file (Android), absolute or relative to the working folder') }
    },
    async ({ app }, extra) => run(() => sim.agentRun(s, app, extra.signal))
  )

  server.registerTool(
    T.simSnapshot,
    { description: 'Reads the screen as a list of elements (role, label, value, frame in points) with refs for sim_tap, sim_type and sim_swipe. Call it again after every change.', inputSchema: {} },
    async (_a, extra) => run(() => sim.agentSnapshot(s, extra.signal))
  )

  server.registerTool(
    T.simTap,
    {
      description: 'Taps an element (ref, or its exact label) or a point. Check the effect afterwards.',
      inputSchema: {
        ref: ref.optional(),
        label: z.string().optional().describe('Exact label, if it exists only once on the screen'),
        x: z.number().optional(),
        y: z.number().optional(),
        seconds: z.number().min(0.05).max(5).optional().describe('Hold time; 0.8 or more is a long press')
      }
    },
    async (a, extra) => run(() => sim.agentTap(s, a, extra.signal))
  )

  server.registerTool(
    T.simSwipe,
    {
      description: 'Swipes with one finger. direction is the movement of the finger: "up" scrolls further down in a list. With ref only within this element. from/to for exact paths, e.g. from the left edge to go back.',
      inputSchema: { direction: z.enum(['up', 'down', 'left', 'right']).optional(), ref: ref.optional(), from: point.optional(), to: point.optional(), seconds: z.number().min(0.1).max(3).optional() }
    },
    async (a, extra) => run(() => sim.agentSwipe(s, a, extra.signal))
  )

  server.registerTool(
    T.simType,
    {
      description: 'Enters text into a field (ref; without it, into the focused field). The text goes through the device\'s pasteboard. Never types into password fields.',
      inputSchema: { text: z.string().min(1).max(20_000), ref: ref.optional(), replace: z.boolean().optional().describe('Replace the current content'), submit: z.boolean().optional().describe('Press Enter afterwards') }
    },
    async (a, extra) => run(() => sim.agentType(s, a, extra.signal))
  )

  server.registerTool(
    T.simButton,
    { description: 'Presses a button of the device. back: only Android; action: only iPhone.', inputSchema: { button: z.enum(['home', 'back', 'lock', 'app-switcher', 'volume-up', 'volume-down', 'action']) } },
    async ({ button }, extra) => run(() => sim.agentButton(s, button, extra.signal))
  )

  server.registerTool(
    T.simScreenshot,
    { description: 'Screenshot of the device. For text and controls sim_snapshot is cheaper and more precise; use this for layout, colors and images.', inputSchema: {} },
    async (_a, extra) =>
      run(async () => {
        const r = await sim.agentScreenshot(s, extra.signal)
        return { content: [{ type: 'image', data: r.jpg, mimeType: 'image/jpeg' }, { type: 'text', text: r.text }] }
      })
  )

  server.registerTool(
    T.simLogs,
    {
      description: 'Last log lines of the app started with sim_run (otherwise errors of the device).',
      inputSchema: { seconds: z.number().min(5).max(600).optional().describe('Period, default 60'), contains: z.string().optional().describe('Only lines with this text') }
    },
    async (a, extra) => run(() => sim.agentLogs(s, a, extra.signal))
  )

  server.registerTool(
    T.simOpenUrl,
    { description: 'Opens an address on the device: https://… in its browser or a deep link such as myapp://path.', inputSchema: { url: z.string().min(1) } },
    async ({ url }, extra) => run(() => sim.agentOpenUrl(s, url, extra.signal))
  )

  server.registerTool(T.simClose, { description: 'Releases the simulator of this thread when you are done with it.', inputSchema: {} }, async () => run(() => sim.agentClose(s)))
}
