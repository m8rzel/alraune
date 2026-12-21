// Werkzeug artifact_declare (Thread und Koordinator): macht eine HTML-Seite zur Live-Seite. Die Beschreibung ist
// zugleich die Kurz-Anleitung für Harnesses – sie sehen sie in der Werkzeugliste.
import { z } from 'zod'
import { PRODUCT_NAME } from '@shared/brand'
import { declareArtifactForTool, linkHint } from '../mcp/tools'

export const ARTIFACT_DECLARE_DESCRIPTION = [
  'Turns an HTML page (artifact) into a live page: saves a new version with a manifest that declares which connectors (the user\'s MCP servers) and which tools the page may call (tools: read-only, write: changes data). The user consents on first use; everyone on the team uses their own connectors.',
  'How to build the page: `const mcp = await window.alraune.use("mcp")`. If that is null (no connection, e.g. a thumbnail), show a calm notice instead of data.',
  'Read: `await mcp.callTool(server, tool, input)` → { content, structuredContent?, isError? }; take data from structuredContent or JSON.parse(content[0].text).',
  'Live: `const stop = mcp.watchTool(server, tool, input, (result, meta) => …, { refetchInterval: 60000 })` (at least 10 s; meta.stale = last saved state, meta.error on errors).',
  `Errors throw an Error with code: consent_denied (also: change not confirmed), server_not_connected (connector missing; show a hint like "Connect in ${PRODUCT_NAME}"), write_not_allowed (tool listed under tools but not marked read-only), blocked, rate_limited (30/min), too_large (256 KB), timeout (15 s).`,
  'Insert data only with textContent/createElement, never with innerHTML. No fetch calls of your own and no external scripts: network only through use("fetch") with declared addresses (capabilities.fetch).',
  'Tools that change data (and all without readOnlyHint) belong under write: the user allows them one by one and confirms every call with a preview of the input. Use them sparingly and name inputs clearly. artifact_update keeps the manifest; remove: true removes it.',
  'Storage (capabilities.store, no consent dialog): `const db = await window.alraune.use("store")`; `db.collection("tasks").add({…})`, `.doc(id).get()/set(data, {merge})/update(data)/delete()`, `.where(field, "==", value).orderBy(field, "desc").limit(50).get()` (operators ==, !=, <, <=, >, >=, in, array-contains), `onSnapshot(cb)` on a collection or document (also reports changes from other devices), `db.user.id()`. Each result is { id, path, data, owner, updatedAt }. Paths: collection/id[/collection/id], parts made of letters, digits, - and _.',
  'Rules per collection: rules: { "tasks": { read: "view", write: "interact" }, "rooms/*/messages": { read: "view", write: "owner" }, "*": {…} }. view = everyone who can see the page; interact = everyone who may edit it (not "comment only"); admin = project owners/admins; owner = whoever created the record. Default: read view, write interact. Limits: 64 KB per record, 5 MB and 10,000 records per page, 120 changes per minute; error codes forbidden, too_large, rate_limited. The collection users is reserved: users/<db.user.id()>/… is private data of that person only (stays on their device, rules do not apply there), so name shared profiles differently, e.g. profile/<id>.',
  'Files (capabilities.downloads: true): `const dl = await window.alraune.use("downloads"); await dl.save("export.csv", text)` → { saved }. Always opens the save dialog; content as text, Uint8Array or Blob, at most 25 MB, 10 per minute; extensions txt, csv, tsv, json, md, xml, ics, vcf, pdf, png, jpg, jpeg, gif, webp, xlsx, docx, pptx.',
  'Room (capabilities.room: {} or { topics: { "boss": "admin" } }): presence and short events between everyone who has the page open right now (other windows, own devices, team); nothing is stored. `const room = await window.alraune.use("room")`; `room.emit(event, data)` (at most 16 KB, 20/s), `room.on(event, (data, from) => …)` → stop, `room.presence({ cursor })` (own state, partial update, undefined deletes), `room.onPeers(peers => …)` with { id, user, you, state }, `room.join("group-1")` for a separate room. Everyone with edit rights can send events; topics marked "admin" only owners/admins; viewers only send presence.',
  'Answers (capabilities.ask: {}): short text answers through the viewer\'s Claude Code, without tools and without memory, after consent. `const ask = await window.alraune.use("ask")` (null if unavailable); `const { text, truncated } = await ask("Summarize: …", { onText: ({ text }) => …, signal, system })`, also with history [{ role: "user"|"assistant", content }] (ending with user); `ask.json(prompt)` returns parsed JSON; error codes not_granted, rate_limited (6/min, 60/day), too_large (32,000 characters), cancelled, timeout (120 s), invalid_json.',
  'Network (capabilities.fetch: { allow: ["https://api.example.com/v1/", { url: "https://api.github.com/", methods: ["GET","POST"], secrets: ["GITHUB_TOKEN"] }] }): `const net = await window.alraune.use("fetch")`; `const r = await net.fetch(url, { method, headers, body })` → { ok, status, headers.get(), text(), json(), arrayBuffer(), redacted }. Only https addresses from the list (host + path prefix, redirects only within it), no internal addresses. Never write credentials into the page: `headers: { Authorization: "Bearer {{secret:GITHUB_TOKEN}}" }`. The person enters the value under Settings › Live pages (only for specific hosts); the app inserts it and redacts it in responses. Placeholders only in headers and body, never in the address. Consent per host; methods other than GET/HEAD are confirmed on every call unless the person allowed this page to make changes without asking. Limits like mcp (30/min, 256 KB, 15 s); error codes not_declared, consent_denied, secret_missing, blocked, write_not_allowed.',
  'Pages from Claude: `window.claude.use("db"|"room"|"sample"|"user"|"mcp"|"downloads")` works too (db = store with snap.exists/snap.data(), private under data/users/<id>; sample = ask). Instead of capabilities, claude_capabilities can carry over the Claude manifest ({ db: { rules }, room, sample, mcp, downloads }); anything that does not fit is listed in the notes of the reply.'
].join(' ')

const serverSchema = z.object({
  server: z.string().describe(`Name of the connector in ${PRODUCT_NAME}, e.g. "linear"`),
  match: z.string().optional().describe('Fallback matching the host of the connector URL, e.g. "*.atlassian.net"'),
  tools: z.array(z.string()).describe('Read-only tools the page calls'),
  write: z.array(z.string()).optional().describe('Tools that change data (every call is confirmed)')
})

const level = z.enum(['view', 'interact', 'admin', 'owner'])

export const artifactDeclareSchema = {
  artifact_id: z.string().min(1),
  capabilities: z
    .object({
      mcp: z.object({ servers: z.array(serverSchema) }).optional(),
      store: z
        .object({ rules: z.record(z.string(), z.object({ read: level, write: level })).optional().describe('Rules per collection path, IDs as *') })
        .optional()
        .describe('Shared storage of the page'),
      downloads: z.boolean().optional().describe('Save files through the save dialog'),
      room: z
        .object({ topics: z.record(z.string(), z.enum(['interact', 'admin'])).optional().describe('Who may send an event; default interact') })
        .optional()
        .describe('Presence and events between open pages'),
      ask: z.object({}).optional().describe('Short answers through the viewer\'s Claude Code'),
      fetch: z
        .object({
          allow: z
            .array(
              z.union([
                z.string(),
                z.object({
                  url: z.string().describe('https://host/path-prefix'),
                  methods: z.array(z.enum(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'])).optional().describe('Default GET; others are confirmed on every call'),
                  secrets: z.array(z.string()).optional().describe('Placeholders {{secret:NAME}} that may be inserted here')
                })
              ])
            )
            .describe('Allowed addresses, at most 20')
        })
        .optional()
        .describe('Network access through the app, only these addresses')
    })
    .optional()
    .describe('Capabilities (at least one); required unless remove or claude_capabilities is set'),
  claude_capabilities: z
    .record(z.string(), z.unknown())
    .optional()
    .describe('Manifest of a Claude page ({ db, room, sample, mcp, downloads }); carried over instead of capabilities'),
  html: z.string().optional().describe('Complete HTML of the new version; without it the current content stays'),
  note: z.string().optional(),
  remove: z.boolean().optional().describe('Remove capabilities (new version without a manifest)')
}

export function runArtifactDeclare(
  scope: { projectId: string; threadId: string | null },
  a: { artifact_id: string; capabilities?: unknown; claude_capabilities?: unknown; html?: string; note?: string; remove?: boolean }
): string {
  const { artifact, summary } = declareArtifactForTool(scope, a.artifact_id, a)
  return `Saved: ${artifact.title} (${artifact.id}) is now version ${artifact.version}: ${summary}. The user consents when opening it. ${linkHint(artifact)}`
}
