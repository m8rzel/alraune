// Local Leitstand MCP server: Streamable HTTP on 127.0.0.1, random port, bearer token per app start.
// Thread scope via the query: /mcp?project=<id>&thread=<id>. Stateless: a fresh McpServer per HTTP request.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { randomBytes, timingSafeEqual, createHmac } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import { registerAppControlMcpTools } from '../accessibility/mcp-tools'
import { registerBrowserMcpTools } from '../browser/mcp-tools'
import { registerSimulatorMcpTools } from '../simulator/mcp-tools'
import { getRepo } from '../context'
import { addAgentReaction, removeAgentReaction } from '../messages/reactions'
import { HARNESS_LABELS } from '@shared/types'
import { coordinatorToolDefs } from '../coordinator/tools'
import { DECISION_CARD_RULES, DECISION_FIELDS, runDecisionRequest } from './decision-tool'
import { designToolDefs } from './design-tools'
import { modelToolDefs } from './model-tools'
import { connectorSetupToolDefs } from '../hub/connector-setup'
import { threadScheduleToolDefs } from '../hub/schedule-tools'
import { ARTIFACT_DECLARE_DESCRIPTION, artifactDeclareSchema, runArtifactDeclare } from '../runtime/declare-tool'
import { attachedText, attachToThread } from '../threads/result-files'
import { answerGuardHook, askForPlaceHook, isGuardPath, setKillGuardBase } from '../permissions/kill-guard'
import { proxyConnectorRequest } from '../hub/connector-proxy'
import { MCP_SERVER_NAME, MCP_TOOL_NAMES, MCP_UPFRONT_TOOLS, UPFRONT_META, reservedMcpThreadProject, setMcpEndpointResolver, type McpEndpoint, type McpEndpointScope } from './endpoint'
import {
  linkHint,
  listArtifactsText,
  messageCoordinator,
  publishArtifact,
  readArtifactForTool,
  updateArtifactForTool,
  exportArtifactForTool,
  readMemory,
  requestPermission,
  setThreadChecklist,
  ToolError,
  writeMemory
} from './tools'
import { PRODUCT_NAME } from '@shared/brand'
import { DOWNLOAD_FORMATS, type DownloadFormat } from '@shared/download'

export interface McpScope {
  projectId: string
  threadId: string | null
  /** 'coordinator': tools of the project coordinator instead of the thread tools. */
  role?: 'thread' | 'coordinator'
}

export interface RunningMcpServer {
  port: number
  token: string
  url: string
  endpoint(scope: McpEndpointScope): McpEndpoint
  close(): Promise<void>
}

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] })
const fail = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }], isError: true })

/** Runs a tool function and turns errors into readable tool errors. */
async function run(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!(err instanceof ToolError)) console.error('[mcp] Tool error:', err)
    return fail(msg)
  }
}

/**
 * New McpServer where the core tools (MCP_UPFRONT_TOOLS) are loaded immediately in Claude Code instead of behind
 * ToolSearch. Applies to all registerTool calls, including those from the browser, app and design modules.
 */
export function newLeitstandMcpServer(): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: '0.1.0' })
  const register = server.registerTool.bind(server) as (name: string, config: Record<string, unknown>, cb: unknown) => unknown
  ;(server as unknown as { registerTool: typeof register }).registerTool = (name, config, cb) =>
    register(name, MCP_UPFRONT_TOOLS.has(name) ? { ...config, _meta: { ...((config._meta as object) ?? {}), ...UPFRONT_META } } : config, cb)
  return server
}

/**
 * Coordinator scope: the same tools the coordinator of every harness gets (start and message threads,
 * memory, routing, checklists, decisions, artifacts, device switch). No browser or app control.
 */
export function buildCoordinatorMcpServer(projectId: string): McpServer {
  const server = newLeitstandMcpServer()
  for (const def of coordinatorToolDefs(projectId)) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown, extra: { signal?: AbortSignal }) =>
      def.handler(args as never, { signal: extra.signal })
    )
  }
  return server
}

/** Builds the MCP server with all thread tools for a scope (project + optional thread). */
export function buildThreadMcpServer(scope: McpScope): McpServer {
  if (scope.role === 'coordinator') return buildCoordinatorMcpServer(scope.projectId)
  const server = newLeitstandMcpServer()
  const needThread = (): string => {
    if (!scope.threadId) throw new ToolError('This tool needs a thread scope (?thread=… in the MCP URL).')
    return scope.threadId
  }
  const author = scope.threadId ? `thread:${scope.threadId}` : 'mcp'

  server.registerTool(
    MCP_TOOL_NAMES.checklistSet,
    {
      description:
        'Sets the whole checklist of this thread (replaces the previous one). Keep exactly one item on "doing": it is shown as the current step.',
      inputSchema: {
        items: z.array(z.object({ text: z.string().min(1), state: z.enum(['todo', 'doing', 'done']) })).describe('All items in order')
      }
    },
    async ({ items }) =>
      run(() => {
        const list = setThreadChecklist(needThread(), items)
        return text(`Checklist saved (${list.length} items).`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageReact,
    {
      description: 'Reacts with an emoji to a message in the conversation (without message_id: the user\'s latest message), e.g. 👀 for "seen, working on it" (remove it afterwards with message_unreact) or 👍 on a message that needs no reply. Use sparingly; it does not replace answering a question.',
      inputSchema: { emoji: z.string().min(1).max(16), message_id: z.string().optional() }
    },
    async ({ emoji, message_id }) =>
      run(() => {
        const t = getRepo().getThread(needThread())
        if (!t) throw new ToolError('Thread not found')
        addAgentReaction({ projectId: scope.projectId, threadId: t.id }, emoji, HARNESS_LABELS[t.harness], message_id || undefined)
        return text(`Reaction ${emoji} added.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageUnreact,
    {
      description: 'Removes one of your own reactions (without message_id: from the most recent message that has it), e.g. 👀 once the reply is there.',
      inputSchema: { emoji: z.string().min(1).max(16), message_id: z.string().optional() }
    },
    async ({ emoji, message_id }) =>
      run(() => {
        const t = getRepo().getThread(needThread())
        if (!t) throw new ToolError('Thread not found')
        const m = removeAgentReaction({ projectId: scope.projectId, threadId: t.id }, emoji, HARNESS_LABELS[t.harness], message_id || undefined)
        return text(m ? `Reaction ${emoji} removed.` : `No reaction ${emoji} from you found.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.memoryRead,
    {
      description: 'Reads project memory. Without slug: instructions, goal, all memory documents and a list of slugs. With slug: exactly that document.',
      inputSchema: { slug: z.string().optional().describe('e.g. "memory", "zielbild" (goal), "routing"') }
    },
    async ({ slug }) => run(() => text(readMemory(scope.projectId, slug || undefined)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.memoryWrite,
    {
      description: 'Writes a project memory document (whole new content, Markdown). Every change is saved as a new version. Creates the document if it does not exist.',
      inputSchema: {
        slug: z.string().min(1),
        content: z.string(),
        title: z.string().optional().describe('Title, only when creating')
      }
    },
    async ({ slug, content, title }) =>
      run(() => {
        const doc = writeMemory(scope.projectId, slug, content, author, title)
        return text(`Saved: ${doc.slug}, version ${doc.version}.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.decisionRequest,
    {
      description:
        `Asks the user for a decision (a card in the app) and waits for the answer. Use it when you cannot reasonably continue without their choice. ${DECISION_CARD_RULES}`,
      inputSchema: DECISION_FIELDS
    },
    async (args, extra) => run(async () => text(await runDecisionRequest(scope, args, extra.signal)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageCoordinator,
    {
      description:
        'Tells the coordinator something during your work (e.g. a question for other threads, an obstacle, an interim result). The user sees only summary; text is for the coordinator and stays folded away. Not needed for the final result: your last reply reaches the coordinator anyway. If you need an answer from the user, use decision_request.',
      inputSchema: {
        summary: z
          .string()
          .trim()
          .min(1)
          .describe('For the user: one or two short sentences in plain words, the most important first. No branch, commit, file, command or tool names unless the user needs them to act.'),
        text: z.string().optional().describe('For the coordinator only: technical details it needs, in short paragraphs. Never a question or request to the user, they do not see it. Leave out if summary says it all.'),
        important: z.boolean().optional().describe('true only if the user has to act or must not miss this; then it stays visible even after you have finished.')
      }
    },
    async (note) =>
      run(() => {
        messageCoordinator(scope.projectId, needThread(), note)
        return text('Message sent to the coordinator.')
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactPublish,
    {
      description:
        'Publishes a NEW result to view (self-contained HTML page or Markdown) as an artifact in the project. Not for showing an image or a video: attach those with result_attach. ' +
        'To change or extend an existing artifact or add another take on it – even for large rewrites – ALWAYS use artifact_update with its id (creates a new version in the same artifact), never create a new one. ' +
        'If this thread already has artifacts, the tool refuses until you set new_artifact: true – only if the user explicitly wants an additional, separate artifact.',
      inputSchema: {
        title: z.string().min(1),
        html: z.string().optional().describe('Complete HTML document'),
        markdown: z.string().optional(),
        new_artifact: z.boolean().optional().describe('Only true if the user explicitly wants an additional, separate artifact although the thread already has one')
      }
    },
    async ({ title, html, markdown, new_artifact }) =>
      run(() => {
        const art = publishArtifact(scope, { title, html, markdown, newArtifact: new_artifact })
        return text(`Artifact published: ${art.title} (${art.id}). ${linkHint(art)}`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.resultAttach,
    {
      description:
        'Attaches files you produced directly to the chat. Images and videos appear large (videos with a player), in the thread and in the project chat – ' +
        'always use this to show an image or a video, never an HTML page or artifact around it. Other files (PDFs, exports, 3D models, spreadsheets …) appear as tiles with preview, Open and Show in Finder. ' +
        'Use this instead of listing paths. Images and videos are copied, so they may also come from the temp folder; other files stay where they are.',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(200).describe('Paths: absolute or relative to the working folder'),
        note: z.string().max(500).optional().describe('Optional: one sentence on what the files are')
      }
    },
    async ({ paths, note }) =>
      run(async () => text(attachedText(await attachToThread(needThread(), paths, note))))
  )

  for (const def of [...designToolDefs(scope), ...modelToolDefs(scope)]) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown, extra: { signal?: AbortSignal }) =>
      def.handler(args as never, { signal: extra.signal })
    )
  }

  // Scheduled tasks in Alraune's scheduler (instead of the harness's CronCreate, which ends with the process)
  for (const def of threadScheduleToolDefs(scope.projectId, scope.threadId)) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown) => def.handler(args as never))
  }

  // Chat that sets up a connector ("Set up with agent"), nowhere else
  for (const def of connectorSetupToolDefs(scope.projectId, scope.threadId)) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown, extra: { signal?: AbortSignal }) =>
      def.handler(args as never, { signal: extra.signal })
    )
  }

  server.registerTool(
    MCP_TOOL_NAMES.artifactList,
    { description: 'Lists the project\'s artifacts (id, title, kind, version), regardless of which harness created them.', inputSchema: {} },
    async () => run(() => text(listArtifactsText(scope.projectId)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactRead,
    {
      description: 'Reads the content of an artifact (HTML or Markdown source), by default the current version.',
      inputSchema: { artifact_id: z.string().min(1), version: z.number().int().positive().optional() }
    },
    async ({ artifact_id, version }) => run(() => text(readArtifactForTool(scope.projectId, artifact_id, version)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactUpdate,
    {
      description: 'Saves a new version of an existing artifact (complete new content as HTML or Markdown). Older versions are kept.',
      inputSchema: {
        artifact_id: z.string().min(1),
        html: z.string().optional().describe('Complete HTML document'),
        markdown: z.string().optional(),
        note: z.string().optional().describe('Briefly: what changed')
      }
    },
    async ({ artifact_id, html, markdown, note }) =>
      run(() => {
        const a = updateArtifactForTool(scope, artifact_id, { html, markdown, note })
        return text(`Saved: ${a.title} (${a.id}) is now version ${a.version}. ${linkHint(a)}`)
      })
  )

  server.registerTool(MCP_TOOL_NAMES.artifactDeclare, { description: ARTIFACT_DECLARE_DESCRIPTION, inputSchema: artifactDeclareSchema }, async (a) =>
    run(() => text(runArtifactDeclare(scope, a)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactExport,
    {
      description: 'Saves an artifact as a file in the "Exporte" folder of the project folder: html (one self-contained file), zip (everything with index.html and README), pdf, png (1×), png2x (double resolution), md (Markdown source) or original. Without format, the most complete one. Replies with the path.',
      inputSchema: {
        artifact_id: z.string().min(1),
        format: z.enum(DOWNLOAD_FORMATS as [DownloadFormat, ...DownloadFormat[]]).optional(),
        version: z.number().int().positive().optional()
      }
    },
    async ({ artifact_id, format, version }) => run(async () => text(await exportArtifactForTool(scope.projectId, artifact_id, format, version)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.permissionRequest,
    {
      description: 'Permission prompt for claude --permission-prompt-tool. Asks the user whether a tool may run.',
      inputSchema: {
        tool_name: z.string(),
        input: z.record(z.string(), z.unknown()),
        tool_use_id: z.string().optional()
      }
    },
    async ({ tool_name, input }, extra) =>
      run(async () => {
        const res = await requestPermission(scope, tool_name, input, extra.signal)
        return text(JSON.stringify(res))
      })
  )

  registerBrowserMcpTools(server, scope)
  registerAppControlMcpTools(server, scope)
  registerSimulatorMcpTools(server, scope)
  return server
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > 20 * 1024 * 1024) {
        reject(new Error('Request too large'))
        req.destroy()
        return
      }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw) return resolve(undefined)
      try {
        resolve(JSON.parse(raw))
      } catch (e) {
        reject(e)
      }
    })
    req.on('error', reject)
  })
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  if (res.headersSent) return
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

function tokenOk(header: string | undefined, token: string): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header ?? '')
  if (!m) return false
  const a = Buffer.from(m[1].trim())
  const b = Buffer.from(token)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Derives a token per project/thread (or coordinator) from the server secret (HMAC-SHA256). */
export function scopeToken(secret: string, projectId: string | null, threadId: string | null, role: string | null = null): string {
  const base = `${projectId ?? ''}|${threadId ?? ''}`
  return createHmac('sha256', secret).update(role === 'coordinator' ? `${base}|coordinator` : base).digest('base64url')
}

/** Determines the scope from the query; project from the thread if necessary. */
function scopeFromUrl(url: URL): McpScope | null {
  const threadId = url.searchParams.get('thread') || null
  let projectId = url.searchParams.get('project') || null
  const role = url.searchParams.get('role')
  const repo = getRepo()
  if (role === 'coordinator') {
    // Coordinator: always a project, never a thread
    if (threadId || !projectId || !repo.getProject(projectId)) return null
    return { projectId, threadId: null, role: 'coordinator' }
  }
  if (role) return null
  if (threadId) {
    const t = repo.getThread(threadId)
    // Reserved (prewarmed new chat): connection allowed, tools only run after creation
    const owner = t?.projectId ?? reservedMcpThreadProject(threadId)
    if (!owner) return null
    if (projectId && projectId !== owner) return null
    projectId = owner
  }
  if (!projectId || !repo.getProject(projectId)) return null
  return { projectId, threadId }
}

export async function startMcpServer(opts: { port?: number; token?: string } = {}): Promise<RunningMcpServer> {
  const token = opts.token ?? randomBytes(24).toString('base64url')

  const http: Server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      // Lock against mass killing (kill-guard.ts): hooks of the harnesses have a command checked before it runs
      if (isGuardPath(url.pathname)) {
        if (req.method !== 'POST') return sendJson(res, 405, { error: 'Method not allowed' })
        const body = await readBody(req)
        const thread = url.searchParams.get('thread')
        const answer = answerGuardHook(body, url.searchParams.has('remote')) || (thread ? await askForPlaceHook(body, thread) : '')
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' }).end(answer)
        return
      }
      // Connector proxy (connector-proxy.ts): same thread token, Leitstand inserts the credentials
      const proxied = /^\/connector\/([A-Za-z0-9_-]{1,80})$/.exec(url.pathname)
      if (proxied) {
        if (!tokenOk(req.headers.authorization, scopeToken(token, url.searchParams.get('project'), url.searchParams.get('thread'), url.searchParams.get('role'))))
          return sendJson(res, 401, { error: 'Unauthorized' })
        const scope = scopeFromUrl(url)
        if (!scope) return sendJson(res, 400, { error: 'Unknown project or thread' })
        // Coordinator: only explicitly enabled connectors and there only read-only tools (checked by the proxy)
        return await proxyConnectorRequest(req, res, proxied[1], scope.projectId, scope.threadId, scope.role === 'coordinator')
      }
      if (url.pathname !== '/mcp') return sendJson(res, 404, { error: 'Not found' })
      // Token is bound to project+thread: a thread can't pose as another
      if (!tokenOk(req.headers.authorization, scopeToken(token, url.searchParams.get('project'), url.searchParams.get('thread'), url.searchParams.get('role'))))
        return sendJson(res, 401, { error: 'Unauthorized' })
      if (req.method !== 'POST') {
        // Stateless: no SSE channel via GET, no sessions to delete
        res.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      const scope = scopeFromUrl(url)
      if (!scope) return sendJson(res, 400, { error: 'Unknown project or thread' })
      const body = await readBody(req)
      const server = buildThreadMcpServer(scope)
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, body)
    } catch (err) {
      console.error('[mcp] Request failed:', err)
      sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null })
    }
  })
  // Don't cut long tool calls (decisions) with server timeouts
  http.requestTimeout = 0
  http.headersTimeout = 60_000
  http.keepAliveTimeout = 5_000

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port ?? 0, '127.0.0.1', () => resolve())
  })
  const port = (http.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}/mcp`
  setKillGuardBase(`http://127.0.0.1:${port}`)

  const endpoint = (scope: McpEndpointScope): McpEndpoint => {
    const q = new URLSearchParams({ project: scope.projectId })
    const coordinator = scope.role === 'coordinator'
    if (coordinator) q.set('role', 'coordinator')
    else if (scope.threadId) q.set('thread', scope.threadId)
    return { url: `${base}?${q.toString()}`, token: scopeToken(token, scope.projectId, coordinator ? null : (scope.threadId ?? null), coordinator ? 'coordinator' : null) }
  }

  return {
    port,
    token,
    url: base,
    endpoint,
    close: () =>
      new Promise<void>((resolve) => {
        http.closeAllConnections?.()
        http.close(() => resolve())
      })
  }
}

let running: RunningMcpServer | null = null

/** App start: start the server and set the endpoint resolver. */
export async function startAppMcpServer(): Promise<RunningMcpServer> {
  if (running) return running
  running = await startMcpServer()
  setMcpEndpointResolver(running.endpoint)
  console.log(`[mcp] ${PRODUCT_NAME} MCP server running on 127.0.0.1:${running.port}`)
  return running
}

export function getRunningMcpServer(): RunningMcpServer | null {
  return running
}
