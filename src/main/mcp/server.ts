// Lokaler Leitstand-MCP-Server: Streamable HTTP auf 127.0.0.1, zufälliger Port, Bearer-Token pro App-Start.
// Thread-Bezug über die Query: /mcp?project=<id>&thread=<id>. Zustandslos: pro HTTP-Anfrage ein frischer McpServer.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { randomBytes, timingSafeEqual, createHmac } from 'node:crypto'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { z } from 'zod'
import { registerAppControlMcpTools } from '../accessibility/mcp-tools'
import { registerBrowserMcpTools } from '../browser/mcp-tools'
import { getRepo } from '../context'
import { addAgentReaction, removeAgentReaction } from '../messages/reactions'
import { HARNESS_LABELS } from '@shared/types'
import { coordinatorToolDefs } from '../coordinator/tools'
import { designToolDefs } from './design-tools'
import { threadScheduleToolDefs } from '../hub/schedule-tools'
import { ARTIFACT_DECLARE_DESCRIPTION, artifactDeclareSchema, runArtifactDeclare } from '../runtime/declare-tool'
import { attachToThread } from '../threads/result-files'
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
  requestDecisionAndWait,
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
  /** 'coordinator': Werkzeuge des Projekt-Koordinators statt der Thread-Werkzeuge. */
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

/** Führt eine Werkzeug-Funktion aus und macht Fehler zu lesbaren Tool-Fehlern. */
async function run(fn: () => Promise<CallToolResult> | CallToolResult): Promise<CallToolResult> {
  try {
    return await fn()
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (!(err instanceof ToolError)) console.error('[mcp] Werkzeugfehler:', err)
    return fail(msg)
  }
}

/**
 * Neuer McpServer, bei dem die Kernwerkzeuge (MCP_UPFRONT_TOOLS) in Claude Code sofort geladen werden statt hinter
 * ToolSearch. Gilt für alle registerTool-Aufrufe, auch die aus Browser-, App- und Design-Modulen.
 */
export function newLeitstandMcpServer(): McpServer {
  const server = new McpServer({ name: MCP_SERVER_NAME, version: '0.1.0' })
  const register = server.registerTool.bind(server) as (name: string, config: Record<string, unknown>, cb: unknown) => unknown
  ;(server as unknown as { registerTool: typeof register }).registerTool = (name, config, cb) =>
    register(name, MCP_UPFRONT_TOOLS.has(name) ? { ...config, _meta: { ...((config._meta as object) ?? {}), ...UPFRONT_META } } : config, cb)
  return server
}

/**
 * Koordinator-Bezug: dieselben Werkzeuge, die der Koordinator jeder Harness bekommt (Threads starten und anschreiben,
 * Memory, Routing, Checklisten, Entscheidungen, Artefakte, Gerätewechsel). Keine Browser- oder App-Steuerung.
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

/** Baut den MCP-Server mit allen Thread-Werkzeugen für einen Bezug (Projekt + optional Thread). */
export function buildThreadMcpServer(scope: McpScope): McpServer {
  if (scope.role === 'coordinator') return buildCoordinatorMcpServer(scope.projectId)
  const server = newLeitstandMcpServer()
  const needThread = (): string => {
    if (!scope.threadId) throw new ToolError('Dieses Werkzeug braucht einen Thread-Bezug (?thread=… in der MCP-URL).')
    return scope.threadId
  }
  const author = scope.threadId ? `thread:${scope.threadId}` : 'mcp'

  server.registerTool(
    MCP_TOOL_NAMES.checklistSet,
    {
      description:
        'Setzt die ganze Checkliste dieses Threads (ersetzt die bisherige). Halte genau einen Punkt auf "doing" – er wird als aktueller Schritt angezeigt.',
      inputSchema: {
        items: z.array(z.object({ text: z.string().min(1), state: z.enum(['todo', 'doing', 'done']) })).describe('Alle Punkte in Reihenfolge')
      }
    },
    async ({ items }) =>
      run(() => {
        const list = setThreadChecklist(needThread(), items)
        return text(`Checkliste gespeichert (${list.length} Punkte).`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageReact,
    {
      description: 'Reagiert mit einem Emoji auf eine Nachricht im Verlauf (ohne message_id: die letzte Nachricht des Nutzers), z. B. 👀 für „gesehen, arbeite daran“ (danach mit message_unreact zurücknehmen) oder 👍 auf eine Nachricht, die keine Antwort braucht. Sparsam einsetzen; ersetzt keine Antwort auf eine Frage.',
      inputSchema: { emoji: z.string().min(1).max(16), message_id: z.string().optional() }
    },
    async ({ emoji, message_id }) =>
      run(() => {
        const t = getRepo().getThread(needThread())
        if (!t) throw new ToolError('Thread nicht gefunden')
        addAgentReaction({ projectId: scope.projectId, threadId: t.id }, emoji, HARNESS_LABELS[t.harness], message_id || undefined)
        return text(`Reaktion ${emoji} gesetzt.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageUnreact,
    {
      description: 'Nimmt eine eigene Reaktion zurück (ohne message_id: an der jüngsten Nachricht, die sie trägt), z. B. 👀, sobald die Antwort da ist.',
      inputSchema: { emoji: z.string().min(1).max(16), message_id: z.string().optional() }
    },
    async ({ emoji, message_id }) =>
      run(() => {
        const t = getRepo().getThread(needThread())
        if (!t) throw new ToolError('Thread nicht gefunden')
        const m = removeAgentReaction({ projectId: scope.projectId, threadId: t.id }, emoji, HARNESS_LABELS[t.harness], message_id || undefined)
        return text(m ? `Reaktion ${emoji} entfernt.` : `Keine Reaktion ${emoji} von dir gefunden.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.memoryRead,
    {
      description: 'Liest Projekt-Memory. Ohne slug: Anweisungen, Zielbild, alle Memory-Dokumente und eine Liste der slugs. Mit slug: genau dieses Dokument.',
      inputSchema: { slug: z.string().optional().describe('z. B. "memory", "zielbild", "routing"') }
    },
    async ({ slug }) => run(() => text(readMemory(scope.projectId, slug || undefined)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.memoryWrite,
    {
      description: 'Schreibt ein Memory-Dokument des Projekts (ganzer neuer Inhalt, Markdown). Jede Änderung wird als neue Version gespeichert. Legt das Dokument an, wenn es fehlt.',
      inputSchema: {
        slug: z.string().min(1),
        content: z.string(),
        title: z.string().optional().describe('Titel, nur beim Anlegen')
      }
    },
    async ({ slug, content, title }) =>
      run(() => {
        const doc = writeMemory(scope.projectId, slug, content, author, title)
        return text(`Gespeichert: ${doc.slug}, Version ${doc.version}.`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.decisionRequest,
    {
      description:
        'Fragt den Nutzer nach einer Entscheidung (Karte in der App) und wartet auf die Antwort. Nutze das, wenn du ohne seine Wahl nicht sinnvoll weiterkommst.',
      inputSchema: {
        question: z.string().min(1),
        options: z.array(z.string().min(1)).min(1).describe('Antwortmöglichkeiten'),
        recommendation: z.string().optional().describe('Deine Empfehlung (Text einer Option)')
      }
    },
    async ({ question, options, recommendation }, extra) =>
      run(async () => {
        const r = await requestDecisionAndWait({ projectId: scope.projectId, threadId: scope.threadId, question, options, recommendation }, extra.signal)
        return text(`Antwort des Nutzers: ${r.label}`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.messageCoordinator,
    {
      description: 'Schickt eine kurze Nachricht in den Projekt-Chat an den Koordinator (z. B. Zwischenstand, Frage an andere Threads, Ergebnis).',
      inputSchema: { text: z.string().min(1) }
    },
    async ({ text: t }) =>
      run(() => {
        messageCoordinator(scope.projectId, needThread(), t)
        return text('Nachricht an den Koordinator geschickt.')
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactPublish,
    {
      description:
        'Veröffentlicht ein NEUES Ergebnis zum Ansehen (eigenständige HTML-Seite oder Markdown) als Artefakt im Projekt. Für Änderungen an einem bestehenden Artefakt artifact_update nehmen.',
      inputSchema: {
        title: z.string().min(1),
        html: z.string().optional().describe('Vollständiges HTML-Dokument'),
        markdown: z.string().optional()
      }
    },
    async ({ title, html, markdown }) =>
      run(() => {
        const art = publishArtifact(scope, { title, html, markdown })
        return text(`Artefakt veröffentlicht: ${art.title} (${art.id}). ${linkHint(art)}`)
      })
  )

  server.registerTool(
    MCP_TOOL_NAMES.resultAttach,
    {
      description:
        'Hängt Dateien, die du erzeugt hast (Bilder, Renderings, PDFs, Exporte, 3D-Modelle, Tabellen …), als Ergebnis an den Chat: Sie erscheinen dort als Kacheln mit Vorschau, Öffnen und Im Finder zeigen. Nutze das statt Pfade aufzulisten. Die Dateien bleiben, wo sie sind (nur ein Verweis).',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(200).describe('Pfade: absolut oder relativ zum Arbeitsordner'),
        note: z.string().max(500).optional().describe('Optional: ein Satz dazu, was die Dateien sind')
      }
    },
    async ({ paths, note }) =>
      run(() => {
        const res = attachToThread(needThread(), paths, note)
        const parts = [res.files.length ? `${res.files.length} Datei(en) angehängt` : 'Nichts angehängt']
        if (res.missing.length) parts.push(`nicht gefunden: ${res.missing.join(', ')}`)
        return text(parts.join(' – '))
      })
  )

  for (const def of designToolDefs(scope)) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown, extra: { signal?: AbortSignal }) =>
      def.handler(args as never, { signal: extra.signal })
    )
  }

  // Geplante Aufgaben im Planer von Alraune (statt CronCreate der Harness, das mit dem Prozess endet)
  for (const def of threadScheduleToolDefs(scope.projectId, scope.threadId)) {
    server.registerTool(def.name, { description: def.description, inputSchema: def.inputSchema }, async (args: unknown) => def.handler(args as never))
  }

  server.registerTool(
    MCP_TOOL_NAMES.artifactList,
    { description: 'Listet die Artefakte des Projekts (id, Titel, Art, Version) – unabhängig davon, welche Harness sie erstellt hat.', inputSchema: {} },
    async () => run(() => text(listArtifactsText(scope.projectId)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactRead,
    {
      description: 'Liest den Inhalt eines Artefakts (HTML oder Markdown-Quelle), standardmäßig die aktuelle Version.',
      inputSchema: { artifact_id: z.string().min(1), version: z.number().int().positive().optional() }
    },
    async ({ artifact_id, version }) => run(() => text(readArtifactForTool(scope.projectId, artifact_id, version)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactUpdate,
    {
      description: 'Speichert eine neue Version eines bestehenden Artefakts (vollständiger neuer Inhalt als HTML oder Markdown). Ältere Versionen bleiben erhalten.',
      inputSchema: {
        artifact_id: z.string().min(1),
        html: z.string().optional().describe('Vollständiges HTML-Dokument'),
        markdown: z.string().optional(),
        note: z.string().optional().describe('Kurz: was sich geändert hat')
      }
    },
    async ({ artifact_id, html, markdown, note }) =>
      run(() => {
        const a = updateArtifactForTool(scope, artifact_id, { html, markdown, note })
        return text(`Gespeichert: ${a.title} (${a.id}) ist jetzt Version ${a.version}. ${linkHint(a)}`)
      })
  )

  server.registerTool(MCP_TOOL_NAMES.artifactDeclare, { description: ARTIFACT_DECLARE_DESCRIPTION, inputSchema: artifactDeclareSchema }, async (a) =>
    run(() => text(runArtifactDeclare(scope, a)))
  )

  server.registerTool(
    MCP_TOOL_NAMES.artifactExport,
    {
      description: 'Legt ein Artefakt als Datei im Ordner „Exporte“ des Projektordners ab: html (eine eigenständige Datei), zip (alles mit index.html und README), pdf, png (1×), png2x (doppelte Auflösung), md (Markdown-Quelle) oder original. Ohne format das Vollständigste. Antwortet mit dem Pfad.',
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
      description: 'Rechte-Abfrage für claude --permission-prompt-tool. Fragt den Nutzer, ob ein Werkzeug ausgeführt werden darf.',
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
  return server
}

function readBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    let size = 0
    req.on('data', (c: Buffer) => {
      size += c.length
      if (size > 20 * 1024 * 1024) {
        reject(new Error('Anfrage zu groß'))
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

/** Leitet aus dem Server-Geheimnis ein Token je Projekt/Thread (bzw. Koordinator) ab (HMAC-SHA256). */
export function scopeToken(secret: string, projectId: string | null, threadId: string | null, role: string | null = null): string {
  const base = `${projectId ?? ''}|${threadId ?? ''}`
  return createHmac('sha256', secret).update(role === 'coordinator' ? `${base}|coordinator` : base).digest('base64url')
}

/** Ermittelt den Bezug aus der Query; Projekt notfalls aus dem Thread. */
function scopeFromUrl(url: URL): McpScope | null {
  const threadId = url.searchParams.get('thread') || null
  let projectId = url.searchParams.get('project') || null
  const role = url.searchParams.get('role')
  const repo = getRepo()
  if (role === 'coordinator') {
    // Koordinator: immer ein Projekt, nie ein Thread
    if (threadId || !projectId || !repo.getProject(projectId)) return null
    return { projectId, threadId: null, role: 'coordinator' }
  }
  if (role) return null
  if (threadId) {
    const t = repo.getThread(threadId)
    // Vorgemerkt (vorgewärmter neuer Chat): Verbindung erlaubt, Werkzeuge laufen erst nach dem Anlegen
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
      // Connector-Proxy (connector-proxy.ts): gleicher Thread-Token, Zugangsdaten setzt Leitstand ein
      const proxied = /^\/connector\/([A-Za-z0-9_-]{1,80})$/.exec(url.pathname)
      if (proxied) {
        if (!tokenOk(req.headers.authorization, scopeToken(token, url.searchParams.get('project'), url.searchParams.get('thread'), url.searchParams.get('role'))))
          return sendJson(res, 401, { error: 'Nicht berechtigt' })
        const scope = scopeFromUrl(url)
        if (!scope) return sendJson(res, 400, { error: 'Unbekanntes Projekt oder unbekannter Thread' })
        // Koordinator: nur ausdrücklich eingeschaltete Connectors und dort nur lesende Werkzeuge (prüft der Proxy)
        return await proxyConnectorRequest(req, res, proxied[1], scope.projectId, scope.threadId, scope.role === 'coordinator')
      }
      if (url.pathname !== '/mcp') return sendJson(res, 404, { error: 'Nicht gefunden' })
      // Token ist an Projekt+Thread gebunden: ein Thread kann sich nicht als anderer ausgeben
      if (!tokenOk(req.headers.authorization, scopeToken(token, url.searchParams.get('project'), url.searchParams.get('thread'), url.searchParams.get('role'))))
        return sendJson(res, 401, { error: 'Nicht berechtigt' })
      if (req.method !== 'POST') {
        // Zustandslos: kein SSE-Kanal per GET, keine Sitzungen zum Löschen
        res.writeHead(405, { Allow: 'POST' }).end()
        return
      }
      const scope = scopeFromUrl(url)
      if (!scope) return sendJson(res, 400, { error: 'Unbekanntes Projekt oder unbekannter Thread' })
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
      console.error('[mcp] Anfrage fehlgeschlagen:', err)
      sendJson(res, 500, { jsonrpc: '2.0', error: { code: -32603, message: 'Interner Fehler' }, id: null })
    }
  })
  // Lange Werkzeugaufrufe (Entscheidungen) nicht durch Server-Zeitlimits kappen
  http.requestTimeout = 0
  http.headersTimeout = 60_000
  http.keepAliveTimeout = 5_000

  await new Promise<void>((resolve, reject) => {
    http.once('error', reject)
    http.listen(opts.port ?? 0, '127.0.0.1', () => resolve())
  })
  const port = (http.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}/mcp`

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

/** App-Start: Server starten und den Endpunkt-Resolver setzen. */
export async function startAppMcpServer(): Promise<RunningMcpServer> {
  if (running) return running
  running = await startMcpServer()
  setMcpEndpointResolver(running.endpoint)
  console.log(`[mcp] ${PRODUCT_NAME}-MCP-Server läuft auf 127.0.0.1:${running.port}`)
  return running
}

export function getRunningMcpServer(): RunningMcpServer | null {
  return running
}
