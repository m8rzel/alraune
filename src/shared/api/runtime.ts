// Live artifacts (stage 1): contracts between page (runtime script), UI and main process.
// An artifact version with a manifest (alraune.json next to the main file) may call read-only tools of the
// user's connectors via the bridge – never directly into the network (CSP connect-src 'none'), always via the broker.
import type { LiveWriteSetting } from '../live-write'

/** File name of the manifest in the version folder. */
export const RUNTIME_MANIFEST_FILE = 'alraune.json'

export interface RuntimeMcpServer {
  /** Name of the connector as it is called in Alraune (e.g. "linear"). */
  server: string
  /** Fallback if no connector has that name: host of the connector address, exact or with a leading "*." (e.g. "*.atlassian.net"). */
  match?: string
  /** Tools the page wants to call (only read-only ones are executed in stage 1). */
  tools: string[]
  /** Writing tools (stage 1: announced, but blocked). */
  write?: string[]
}

/** Level for rules in the storage: view < interact < admin; owner = only whoever created the record (or admins). */
export type StoreLevel = 'view' | 'interact' | 'admin' | 'owner'
export interface StoreRule {
  read: StoreLevel
  write: StoreLevel
}

export interface RuntimeManifest {
  runtime: 1
  capabilities: {
    mcp?: { servers: RuntimeMcpServer[] }
    /** Shared storage of the page; rules per collection path (IDs as *), e.g. { "tasks": {read:'view', write:'interact'} } */
    store?: { rules?: Record<string, StoreRule> }
    /** Save files (always with a save dialog) */
    downloads?: Record<string, never>
    /** Who currently has the page open: presence and short events, nothing is stored (stage 4) */
    room?: { topics?: Record<string, RoomLevel> }
    /** Short, memoryless answers via the viewer's harness, without tools (stage 4) */
    ask?: Record<string, never>
    /** Network access via the broker: only these https addresses (stage 5) */
    fetch?: { allow: RuntimeFetchEntry[] }
  }
}

/** Allowed address: https://host/pathprefix; methods default ['GET']; secrets = placeholders {{secret:NAME}} that may be inserted here */
export interface RuntimeFetchEntry {
  url: string
  methods?: ('GET' | 'HEAD' | 'POST' | 'PUT' | 'PATCH' | 'DELETE')[]
  secrets?: string[]
}

/** Secret in the viewer's vault (the value never leaves the main process) */
export interface RuntimeSecretView {
  name: string
  /** Hosts the value may go to */
  hosts: string[]
  updatedAt: string
}

/** Who may send an event topic: interact = whoever may edit the page (default), admin = owners/admins */
export type RoomLevel = 'interact' | 'admin'

/** Room participant as the page sees them */
export interface RoomPeer {
  /** stable for this session of the page */
  id: string
  /** Account (user.id()) or "local" */
  user: string
  you: boolean
  state: Record<string, unknown>
}

/** Events from the main process to a page (via the UI) */
export type RuntimePush =
  | { topic: 'room.event'; room: string; event: string; data: unknown; from: { id: string; user: string } }
  | { topic: 'room.peers'; room: string; peers: RoomPeer[] }
  | { topic: 'ask.text'; askId: string; text: string; delta: string }

/** Record in the storage (this is also how it lies in the Yjs document). */
export interface StoreRecord {
  data: Record<string, unknown>
  /** Who created it (user.id()) */
  owner: string
  /** Who changed it last */
  by: string
  at: string
  /** Tombstone: deleted (stays in place so that deletion is signed and traceable; counts towards the limits) */
  deleted?: true
  /** Signature of "by" in shared spaces (sync/store-sig.ts) */
  sig?: string
}

export interface StoreQuery {
  where: [string, string, unknown][]
  orderBy: [string, 'asc' | 'desc'][]
  limit: number
}

/** Result for the page */
export interface StoreDoc {
  id: string
  path: string
  data: Record<string, unknown>
  owner: string
  updatedAt: string
}

/** Error codes the page sees as error.code. */
export type RuntimeErrorCode =
  | 'no_manifest'
  | 'invalid_request'
  | 'not_declared'
  | 'consent_required'
  | 'consent_denied'
  | 'server_not_connected'
  | 'blocked'
  | 'write_not_allowed'
  | 'rate_limited'
  | 'too_large'
  | 'timeout'
  | 'tool_error'
  | 'unavailable'
  | 'forbidden'
  /** writing tool: the UI asks with a preview of the input and then calls again */
  | 'confirm_required'
  /** Capability not available here (no suitable harness, org policy, guest) – the page hides the function */
  | 'not_granted'
  | 'cancelled'
  /** sample.json: the answer was not valid JSON */
  | 'invalid_json'
  /** fetch: secret missing from the vault or not allowed for this host */
  | 'secret_missing'

export type RuntimeRequest =
  | { op: 'listTools'; server?: string }
  /**
   * cache: 'fresh' = always fetch anew; 'only' = only the stored state (for the first view of watchTool);
   * 'watch' = like fresh, from watchTool – the call is remembered (encrypted) so that scheduled refreshing can repeat it.
   */
  | { op: 'callTool'; server: string; tool: string; input?: Record<string, unknown>; cache?: 'fresh' | 'only' | 'watch' }
  | { op: 'store.get'; path: string }
  | { op: 'store.query'; collection: string; query?: unknown }
  | { op: 'store.set'; path: string; data: Record<string, unknown>; merge?: boolean }
  | { op: 'store.add'; collection: string; data: Record<string, unknown> }
  | { op: 'store.delete'; path: string }
  /** data: text or bytes; at most 25 MB */
  | { op: 'download'; filename: string; data: string | Uint8Array; mimeType?: string }
  /** Enter a room (name '' = the page's room); instance = this page instance (the UI sets it) */
  | { op: 'room.join'; instance: string; room: string }
  | { op: 'room.leave'; instance: string; room: string }
  | { op: 'room.emit'; instance: string; room: string; event: string; data: unknown }
  | { op: 'room.presence'; instance: string; room: string; state: Record<string, unknown> }
  /** Short answer; askId is assigned by the page (for cancelling and intermediate states) */
  | { op: 'ask'; instance: string; askId: string; messages: AskMessage[]; system?: string }
  | { op: 'ask.cancel'; instance: string; askId: string }
  | { op: 'ask.limits' }
  /** Network: address from the list; placeholders {{secret:NAME}} are inserted by the broker only in headers and body (never in the address) */
  | { op: 'fetch'; url: string; method: string; headers?: Record<string, string>; body?: string }

export interface AskMessage {
  role: 'user' | 'assistant'
  content: string
}

export interface RuntimeToolResult {
  content: unknown[]
  structuredContent?: unknown
  isError?: boolean
}

export type RuntimeReply =
  | { ok: true; result: unknown; cachedAt?: string }
  | {
      ok: false
      code: RuntimeErrorCode
      message: string
      server?: string
      /** Connector exists, but is off in this project */ inactive?: true
      /** ask: partial answer up to the cancellation */ text?: string
      /** confirm_required: what the UI shows for confirmation and returns (fetch) */ confirm?: Omit<RuntimeWriteDecision, 'always'>
    }

export interface RuntimeServerInfo {
  server: string
  match?: string
  tools: string[]
  write: string[]
  /** Matching connector in the project (name) or null = not connected. */
  connector: string | null
  /** Description of the tools according to the connector's last check (missing: unknown). */
  descriptions: Record<string, string>
}

export interface RuntimeConsent {
  allow: boolean
  /** Allowed tools as "server/tool". */
  tools: string[]
  /** Short answers via the own harness allowed (capability ask) */
  ask?: boolean
  at: string
  /** Origin of the versions that were consented to: 'local' (this device, harness, you) or 'team:<author>'. */
  origins?: string[]
  /** Connector ID per server at the time of consent – a different connector requires new consent. */
  connectors?: Record<string, string>
  /** Who consented (user.id()); another person on this device is asked themselves. */
  account?: string
  /** Older state ("always allow" per tool): only takes effect if changing without asking is allowed (autoWrite in RuntimeInfo). */
  alwaysWrite?: string[]
  /** Checkbox "Allow changes by this page without asking": allowed writing tools and methods run without confirmation per call – as long as the setting and org policy permit it */
  autoWrite?: boolean
  /** Scheduled refreshing (explicitly turned on): watched read calls every everyMin minutes, even without an open page */
  refresh?: { everyMin: number }
  /** Hosts the page may reach via fetch (consent per host) */
  hosts?: string[]
}

/** Decision in the consent dialog; autoWrite = "Allow changes by this page without asking" */
export interface RuntimeConsentDecision {
  allow: boolean
  tools: string[]
  ask?: boolean
  hosts?: string[]
  autoWrite?: boolean
}

/** The UI's answer to "This call changes data" */
export interface RuntimeWriteDecision {
  server: string
  tool: string
  input: Record<string, unknown>
  /** Changes by this page (this version of the manifest) from now on without asking – only if autoWrite is allowed */
  always?: boolean
}

export interface RuntimeInfo {
  artifactId: string
  version: number
  checksum: string
  /** Who created this version (harness or person), if known. */
  author: string | null
  servers: RuntimeServerInfo[]
  /** Changing without asking is allowed here (own setting and, if applicable, org policy); then the consent offers the checkbox */
  autoWrite: boolean
  /** Consent to exactly this manifest, this origin and these connectors – or null = ask (again). */
  consent: RuntimeConsent | null
  /** Why it asks again (there was already a consent): another person changed the page, different connector. */
  askAgain: 'author' | 'connector' | 'account' | null
  /** The version came from someone else via team sync. */
  fromTeam: boolean
  /** Storage declared (rules per collection) */
  store: { rules: Record<string, StoreRule> } | null
  downloads: boolean
  room: { topics: Record<string, RoomLevel> } | null
  /** ask declared; harness = what would answer (null: no suitable harness here) */
  ask: { harness: string | null; reason: string | null } | null
  /** fetch declared: paths, methods, secrets per host; missing = secrets missing from the vault for the host */
  fetch: { host: string; paths: string[]; methods: string[]; secrets: string[]; missing: string[] }[] | null
  /** Scheduled refreshing: how many calls the page watches (watchTool), turned on in consent.refresh */
  watched: number
  /** user.id() in the page: account in sync, otherwise "local" */
  userId: string
}

export interface RuntimeLogEntry {
  at: string
  server: string
  tool: string
  status: 'ok' | 'write' | 'cache' | 'cancelled' | RuntimeErrorCode
  ms: number
  bytes: number
}

export interface RuntimeApi {
  /** Capabilities of a version (null: without a manifest). */
  'hub.runtime.info': (artifactId: string, version: number) => RuntimeInfo | null
  /** Call from the page (the UI adds artifact and version, the main process the project). */
  'hub.runtime.call': (artifactId: string, version: number, req: RuntimeRequest) => RuntimeReply
  /** Store consent (per artifact and manifest checksum). */
  'hub.runtime.consent': (artifactId: string, version: number, decision: RuntimeConsentDecision) => RuntimeInfo | null
  /** Page instance closed (channel gone): leave rooms, cancel running answers */
  'hub.runtime.closeInstance': (instance: string) => void
  /** Approve a writing call (once, or from now on without asking if allowed); then the UI calls again. */
  'hub.runtime.confirmWrite': (artifactId: string, version: number, decision: RuntimeWriteDecision) => void
  /** Revoke all consents of an artifact and empty its answer storage. */
  'hub.runtime.revoke': (artifactId: string) => void
  /** Recent calls (newest first). */
  'hub.runtime.log': (artifactId: string) => RuntimeLogEntry[]
  /** Scheduled refreshing on (everyMin, at least 15) or off (null); requires a consent with allow */
  'hub.runtime.setRefresh': (artifactId: string, version: number, everyMin: number | null) => RuntimeInfo | null
  /** Settings › Live pages: confirm changes every time (default) or allow them without asking */
  'hub.runtime.writeSetting': () => LiveWriteSetting
  'hub.runtime.setWriteSetting': (v: LiveWriteSetting) => LiveWriteSetting
  /** Vault "Secrets for live pages": only names and hosts, never values */
  'hub.runtime.secrets.list': () => RuntimeSecretView[]
  /** Create/change; empty value = keep the value (change only hosts) */
  'hub.runtime.secrets.save': (input: { name: string; value?: string; hosts: string[] }) => RuntimeSecretView[]
  'hub.runtime.secrets.remove': (name: string) => RuntimeSecretView[]
}
