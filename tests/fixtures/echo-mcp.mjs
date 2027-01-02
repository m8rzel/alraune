#!/usr/bin/env node
// Small test MCP server for Alraune (local only, no third-party services).
// Tools:
//   leitstand_echo  – returns the fixed code word ECHO_CODEWORD (reading)
//   leitstand_write – appends text to <ECHO_MCP_WRITE_DIR>/echo-write.txt (writing)
// Invocations:
//   node echo-mcp.mjs                         stdio
//   node echo-mcp.mjs --http [--port N]       Streamable HTTP on 127.0.0.1 (path /mcp), port on stdout as a JSON line
//     --token X                               requires "Authorization: Bearer X"
//     --oauth [--token-ttl S]                 built-in fake authorization server (discovery, DCR, PKCE S256, refresh);
//                                             /authorize redirects immediately with a code without sign-in (simulates consent)
// Environment: ECHO_MCP_LOG=<file> writes one JSON line per tool call (proof of real calls).
import { createHash, randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import { z } from 'zod'

export const ECHO_CODEWORD = 'KRANICH-7Q4Z'

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n, d) => {
  const i = argv.indexOf(n)
  return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : d
}

function logCall(tool, args, transport) {
  const f = process.env.ECHO_MCP_LOG
  if (!f) return
  try {
    appendFileSync(f, JSON.stringify({ at: new Date().toISOString(), tool, args, transport }) + '\n')
  } catch {
    /* log is optional */
  }
}

function buildServer(transport) {
  const server = new McpServer({ name: 'leitstand-echo', version: '1.0.0' })
  server.registerTool(
    'leitstand_echo',
    {
      description: 'Liefert das Leitstand-Test-Codewort. Optional wird ein Text zurückgegeben.',
      inputSchema: { text: z.string().optional() },
      annotations: { readOnlyHint: true }
    },
    async ({ text }) => {
      logCall('leitstand_echo', { text }, transport)
      return { content: [{ type: 'text', text: `Codewort: ${ECHO_CODEWORD}${text ? ` · Echo: ${text}` : ''}` }] }
    }
  )
  server.registerTool(
    'leitstand_write',
    {
      description: 'Schreibt eine Zeile in die Test-Datei echo-write.txt (schreibendes Werkzeug).',
      inputSchema: { text: z.string() },
      annotations: { readOnlyHint: false, destructiveHint: false }
    },
    async ({ text }) => {
      logCall('leitstand_write', { text }, transport)
      const dir = process.env.ECHO_MCP_WRITE_DIR
      if (!dir) return { content: [{ type: 'text', text: 'ECHO_MCP_WRITE_DIR fehlt' }], isError: true }
      mkdirSync(dir, { recursive: true })
      appendFileSync(join(dir, 'echo-write.txt'), text + '\n')
      return { content: [{ type: 'text', text: `Geschrieben: ${text}` }] }
    }
  )
  return server
}

// ---------- Fake OAuth (tests only) ----------

const b64url = (buf) => Buffer.from(buf).toString('base64url')
function makeOAuth(base, ttlSec) {
  const clients = new Map() // client_id → { redirect_uris, secret? }
  // controllable via POST /control: dynamic registration on/off, published identity (CIMD) on/off,
  // current issuer ('' = root, otherwise a path like 'as2'), pre-created clients with secret, refresh tokens on/off,
  // single = only the latest sign-in counts (each new one ends all earlier ones, whichever client they belong to)
  const ctl = { dcr: true, cimd: false, as: '', refresh: true, single: false }
  let lastRegistration = null
  const asBase = () => (ctl.as ? `${base}/${ctl.as}` : base)
  const codes = new Map() // code → { client_id, challenge, redirect_uri, resource }
  const access = new Map() // token → expiresAt
  const refresh = new Map() // token → client_id
  const stats = { registrations: 0, authorizations: 0, tokenCalls: 0, refreshes: 0 }
  const issue = (client_id) => {
    const at = 'at_' + b64url(randomBytes(18))
    const rt = 'rt_' + b64url(randomBytes(18))
    access.set(at, Date.now() + ttlSec * 1000)
    if (ctl.refresh) refresh.set(rt, client_id)
    return { access_token: at, token_type: 'Bearer', expires_in: ttlSec, ...(ctl.refresh ? { refresh_token: rt } : {}), scope: 'echo' }
  }
  return {
    stats,
    valid(header) {
      const m = /^Bearer (.+)$/.exec(header ?? '')
      const exp = m ? access.get(m[1]) : undefined
      return !!exp && exp > Date.now()
    },
    async handle(req, res, url, body) {
      const json = (code, o) => {
        res.writeHead(code, { 'content-type': 'application/json' })
        res.end(JSON.stringify(o))
      }
      if (url.pathname.startsWith('/.well-known/oauth-protected-resource'))
        return json(200, { resource: `${base}/mcp`, authorization_servers: [asBase()], scopes_supported: ['echo'] }), true
      if (url.pathname === '/control' && req.method === 'POST') {
        const c = JSON.parse(body || '{}')
        for (const k of ['dcr', 'cimd', 'as', 'refresh', 'single']) if (k in c) ctl[k] = c[k]
        for (const [id, v] of Object.entries(c.clients ?? {})) clients.set(id, v)
        return json(200, ctl), true
      }
      if (url.pathname === '/last-registration') return json(200, lastRegistration ?? {}), true
      if (url.pathname === (ctl.as ? `/.well-known/oauth-authorization-server/${ctl.as}` : '/.well-known/oauth-authorization-server'))
        return (
          json(200, {
            issuer: asBase(),
            authorization_endpoint: `${base}/authorize`,
            token_endpoint: `${base}/token`,
            ...(ctl.dcr ? { registration_endpoint: `${base}/register` } : {}),
            ...(ctl.cimd ? { client_id_metadata_document_supported: true } : {}),
            response_types_supported: ['code'],
            grant_types_supported: ['authorization_code', 'refresh_token'],
            code_challenge_methods_supported: ['S256'],
            token_endpoint_auth_methods_supported: ['none', 'client_secret_basic', 'client_secret_post']
          }),
          true
        )
      if (url.pathname === '/register' && req.method === 'POST') {
        if (!ctl.dcr) return json(404, { error: 'not_found' }), true
        const meta = JSON.parse(body || '{}')
        lastRegistration = meta
        const client_id = 'cl_' + b64url(randomBytes(8))
        clients.set(client_id, { redirect_uris: meta.redirect_uris ?? [] })
        stats.registrations++
        return json(201, { ...meta, client_id, client_id_issued_at: Math.floor(Date.now() / 1000), token_endpoint_auth_method: 'none' }), true
      }
      if (url.pathname === '/authorize') {
        const q = url.searchParams
        const cid = q.get('client_id') ?? ''
        // published identity: the client ID is an https address; the test server does not load it, but only allows loopback
        const c = clients.get(cid) ?? (ctl.cimd && cid.startsWith('https://') && /^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(q.get('redirect_uri') ?? '') ? { redirect_uris: [q.get('redirect_uri')] } : undefined)
        if (!c || !c.redirect_uris.includes(q.get('redirect_uri'))) return json(400, { error: 'invalid_client' }), true
        if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) return json(400, { error: 'invalid_request', error_description: 'PKCE fehlt' }), true
        const code = 'code_' + b64url(randomBytes(12))
        codes.set(code, { client_id: q.get('client_id'), challenge: q.get('code_challenge'), redirect_uri: q.get('redirect_uri'), resource: q.get('resource') })
        stats.authorizations++
        const to = new URL(q.get('redirect_uri'))
        to.searchParams.set('code', code)
        if (q.get('state')) to.searchParams.set('state', q.get('state'))
        res.writeHead(302, { location: to.toString() })
        res.end()
        return true
      }
      if (url.pathname === '/token' && req.method === 'POST') {
        stats.tokenCalls++
        const p = new URLSearchParams(body)
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code') ?? '')
          codes.delete(p.get('code') ?? '')
          if (!c) return json(400, { error: 'invalid_grant' }), true
          const ver = p.get('code_verifier') ?? ''
          if (b64url(createHash('sha256').update(ver).digest()) !== c.challenge) return json(400, { error: 'invalid_grant', error_description: 'PKCE passt nicht' }), true
          if (p.get('redirect_uri') !== c.redirect_uri) return json(400, { error: 'invalid_grant' }), true
          // confidential client: secret via Basic or in the form
          const known = clients.get(c.client_id)
          if (known?.secret) {
            const basic = /^Basic (.+)$/.exec(req.headers.authorization ?? '')
            const [bid, bsec] = basic ? Buffer.from(basic[1], 'base64').toString().split(':').map(decodeURIComponent) : []
            const sent = bsec ?? p.get('client_secret')
            if ((bid ?? p.get('client_id')) !== c.client_id || sent !== known.secret) return json(401, { error: 'invalid_client' }), true
          }
          if (ctl.single) {
            access.clear()
            refresh.clear()
          }
          return json(200, issue(c.client_id)), true
        }
        if (p.get('grant_type') === 'refresh_token') {
          const cid = refresh.get(p.get('refresh_token') ?? '')
          // A renewal only counts for the client it was issued to
          if (!cid || (p.get('client_id') && p.get('client_id') !== cid)) return json(400, { error: 'invalid_grant' }), true
          refresh.delete(p.get('refresh_token'))
          stats.refreshes++
          return json(200, issue(cid)), true
        }
        return json(400, { error: 'unsupported_grant_type' }), true
      }
      if (url.pathname === '/stats') return json(200, stats), true
      return false
    }
  }
}

async function readBody(req) {
  const chunks = []
  for await (const c of req) chunks.push(c)
  return Buffer.concat(chunks).toString('utf8')
}

async function startHttp() {
  const token = opt('--token', process.env.ECHO_MCP_TOKEN)
  const port = Number(opt('--port', '0'))
  let oauth = null
  const srv = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://127.0.0.1')
      const body = req.method === 'POST' ? await readBody(req) : ''
      if (oauth && (await oauth.handle(req, res, url, body))) return
      if (url.pathname !== '/mcp') {
        res.writeHead(404).end()
        return
      }
      if (oauth && !oauth.valid(req.headers.authorization)) {
        const base = `http://127.0.0.1:${srv.address().port}`
        res.writeHead(401, { 'www-authenticate': `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`, 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'invalid_token' }))
        return
      }
      if (!oauth && token && req.headers.authorization !== `Bearer ${token}`) {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      // stateless: one server per request
      const server = buildServer('http')
      const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
      res.on('close', () => {
        void transport.close()
        void server.close()
      })
      await server.connect(transport)
      await transport.handleRequest(req, res, body ? JSON.parse(body) : undefined)
    } catch (err) {
      if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: String(err?.message ?? err) }))
    }
  })
  await new Promise((r) => srv.listen(port, '127.0.0.1', r))
  const base = `http://127.0.0.1:${srv.address().port}`
  if (flag('--oauth')) oauth = makeOAuth(base, Number(opt('--token-ttl', '3600')))
  process.stdout.write(JSON.stringify({ url: `${base}/mcp`, port: srv.address().port }) + '\n')
  const stop = () => srv.close(() => process.exit(0))
  process.on('SIGTERM', stop)
  process.on('SIGINT', stop)
}

if (flag('--http')) await startHttp()
else await buildServer('stdio').connect(new StdioServerTransport())
