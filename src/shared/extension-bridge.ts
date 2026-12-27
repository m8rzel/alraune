// Protocol between Alraune and the optional Chrome extension (extensions/chrome). Without Electron, used in the main process,
// the UI and tests.
//
// Path: extension ⇄ (Native Messaging, stdio) ⇄ host program (extensions/native-host/alraune-bridge-host.cjs)
//      ⇄ (Unix socket in the app data folder, readable only by the user, pairing token) ⇄ Alraune.
// No open localhost port. Chrome starts the host only for the extension with ALRAUNE_EXTENSION_ID
// (allowed_origins in the host manifest). For "My Chrome" the extension passes the driver's CDP
// messages on to Alraune's own tabs (extensions/chrome/control.js).

/** Fixed via the public key "key" in extensions/chrome/manifest.json (ID = sha256 of the key, a–p). */
export const ALRAUNE_EXTENSION_ID = 'nekiokkgegjibofmklchepphlejnljjc'
export const NATIVE_HOST_NAME = 'work.alraune.bridge'
/**
 * ID of the extension in the Chrome Web Store once it is published there (the store assigns it; the "key" from the
 * manifest is removed on upload). null = not yet published. Can additionally be set via ALRAUNE_STORE_EXTENSION_ID.
 */
export const ALRAUNE_STORE_EXTENSION_ID: string | null = null

/** Compare versions like "0.2.0": < 0, 0, > 0 */
export function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map((x) => parseInt(x, 10) || 0)
  const pb = b.split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}

/** Does the loaded extension need to be reloaded? (see ExtensionStatus.extensionReload) */
export function extensionReloadNeeded(o: { connected: boolean; location: string | null; version: string | null; dataDir: string; shippedVersion: string | null }): ExtensionStatus['extensionReload'] {
  if (!o.connected) return null
  if (o.location && o.location !== o.dataDir) return { reason: 'other-folder', from: o.location }
  if (o.version && o.shippedVersion && compareVersions(o.version, o.shippedVersion) < 0) return { reason: 'outdated', from: null }
  return null
}

/** Chrome extension IDs consist of 32 letters a–p. */
export function isExtensionId(id: unknown): id is string {
  return typeof id === 'string' && /^[a-p]{32}$/.test(id)
}

/** Extensions allowed to start the host: the unpacked one (fixed key) and, if set, the one from the store. */
export function allowedExtensionIds(storeId: string | null | undefined = ALRAUNE_STORE_EXTENSION_ID): string[] {
  const ids = [ALRAUNE_EXTENSION_ID]
  if (isExtensionId(storeId) && storeId !== ALRAUNE_EXTENSION_ID) ids.push(storeId)
  return ids
}
/** 3: control via the extension (control/cdp). 2: tab mode (chromeTabMarker/chromeOwnWindow). Extensions with 1 get no chromeWindowId for tabs. */
export const BRIDGE_PROTOCOL_VERSION = 3
/** From this protocol on the extension can control Alraune's tabs in "My Chrome" (control/cdp). */
export const BRIDGE_CONTROL_PROTOCOL = 3
/** Characters per part of a CDP message (at most 3 bytes each, so always below BRIDGE_MAX_MESSAGE). */
export const BRIDGE_CDP_PART = 200_000
/** Largest message in both directions (Native Messaging allows 1 MB towards the extension). */
export const BRIDGE_MAX_MESSAGE = 900_000
/** Longest message to a thread from the side panel. */
export const BRIDGE_MAX_TEXT = 4_000

export interface LiveStep {
  action: string
  /** Short text as in the status bar ("Clicking "Next""). */
  text: string
  at: string
}

/** A browser window/tab in which an agent is currently working (or last worked). */
export interface LiveBrowserSession {
  /** Window key (thread ID or project:<id>). */
  key: string
  threadId: string | null
  projectId: string
  threadTitle: string
  projectName: string
  /** Display name of the harness ("Claude Code"). */
  harness: string | null
  /** Is the thread currently running? */
  running: boolean
  engine: 'builtin' | 'chrome-profile' | 'chrome-user'
  /** Window ID in Chrome (same as the windowId of the extension API), only in Chrome modes. */
  chromeWindowId: number | null
  /**
   * Only in tab mode: marker the tab was created with (about:blank#alraune-…). The extension uses it to remember
   * the tab ID and puts only these tabs into the "Alraune" group.
   */
  chromeTabMarker?: string | null
  /** true = own window per thread: all tabs of this window belong to Alraune. Only then does the extension group the whole window. */
  chromeOwnWindow?: boolean
  step: string
  url: string | null
  title: string | null
  steps: LiveStep[]
  /** Small JPEG previews (data: URLs), newest last. */
  thumbnails: string[]
  updatedAt: string
}

/** Alraune → extension */
export type BridgeToExtension =
  | { type: 'welcome'; app: string; appVersion: string; protocol: number }
  | { type: 'sessions'; sessions: LiveBrowserSession[] }
  | { type: 'result'; id: string; ok: boolean; error?: string }
  /** Start controlling (new channel) or stop it (null). The extension lets go of all tabs from before. */
  | { type: 'control'; channel: string | null }
  /** CDP message (JSON) or a part of it; more = another part follows. */
  | { type: 'cdp'; channel: string; data: string; more: boolean }
  /** Only from the host: connection to Alraune is up (app) or not. */
  | { type: 'status'; app: boolean; reason?: string }
  /** Only between host and Alraune: Alraune identifies itself (proof = HMAC(token, 'app|'+nonce of the host)) */
  | { type: 'auth'; nonce: string; proof: string }

/** Extension → Alraune (the host inserts the token on hello; the extension never knows it) */
export type BridgeFromExtension =
  /** Only between host and Alraune: host asks for proof */
  | { type: 'auth'; nonce: string }
  /**
   * proof = HMAC(token, 'host|'+nonce from Alraune); token only from older hosts. location = data folder the loaded
   * extension comes from (alraune-location.json in its copy), to detect a copy from an old folder.
   */
  | { type: 'hello'; token?: string; proof?: string; extensionVersion: string; protocol: number; location?: string; browser?: string }
  | { type: 'cdp'; channel: string; data: string; more: boolean }
  | { type: 'stop'; id: string; key: string }
  | { type: 'message'; id: string; threadId: string; text: string }
  | { type: 'focus'; id: string; key: string }

/** Checks a message from the extension. null = unknown or invalid (discarded). */
export function parseFromExtension(v: unknown): BridgeFromExtension | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const str = (x: unknown, max = 200) => typeof x === 'string' && x.length > 0 && x.length <= max
  const id = str(o.id, 64)
  switch (o.type) {
    case 'auth':
      return typeof o.nonce === 'string' && /^[0-9a-f]{32,128}$/.test(o.nonce) ? { type: 'auth', nonce: o.nonce } : null
    case 'hello':
      return typeof o.extensionVersion === 'string' && typeof o.protocol === 'number'
        ? {
            type: 'hello',
            token: typeof o.token === 'string' ? o.token : undefined,
            proof: typeof o.proof === 'string' ? o.proof : undefined,
            extensionVersion: o.extensionVersion.slice(0, 40),
            protocol: o.protocol,
            browser: typeof o.browser === 'string' ? o.browser.slice(0, 60) : undefined,
            location: typeof o.location === 'string' ? o.location.slice(0, 1000) : undefined
          }
        : null
    case 'cdp':
      return str(o.channel, 64) && typeof o.data === 'string' && o.data.length <= BRIDGE_CDP_PART
        ? { type: 'cdp', channel: o.channel as string, data: o.data, more: o.more === true }
        : null
    case 'stop':
    case 'focus':
      return id && str(o.key) ? { type: o.type, id: o.id as string, key: o.key as string } : null
    case 'message':
      return id && str(o.threadId) && str(o.text, BRIDGE_MAX_TEXT) ? { type: 'message', id: o.id as string, threadId: o.threadId as string, text: o.text as string } : null
    default:
      return null
  }
}

/** Splits a CDP message into parts for the bridge; never inside a surrogate pair. */
export function cdpParts(text: string, size = BRIDGE_CDP_PART): string[] {
  const parts: string[] = []
  let i = 0
  while (i < text.length) {
    let end = Math.min(text.length, i + size)
    const last = text.charCodeAt(end - 1)
    if (end < text.length && last >= 0xd800 && last <= 0xdbff) end--
    parts.push(text.slice(i, end))
    i = end
  }
  return parts
}

/** Extension ID from the public key (base64 DER) – as Chrome derives it. */
export async function extensionIdFromKey(keyBase64: string, sha256: (data: Uint8Array) => Promise<Uint8Array> | Uint8Array): Promise<string> {
  const der = Uint8Array.from(atob(keyBase64), (c) => c.charCodeAt(0))
  const hash = await sha256(der)
  let hex = ''
  for (const b of hash.slice(0, 16)) hex += b.toString(16).padStart(2, '0')
  return [...hex].map((h) => String.fromCharCode(97 + parseInt(h, 16))).join('')
}

export interface ExtensionStatus {
  /** Host program and host manifest are in place. */
  hostInstalled: boolean
  /** An extension is currently connected. */
  connected: boolean
  /** It can control "My Chrome" (Chrome then does not ask on every connection). */
  canControl: boolean
  extensionVersion: string | null
  /** Folder of the unpacked extension (for loading in chrome://extensions). */
  extensionDir: string | null
  /**
   * Chrome is not using the current copy: other-folder = copy from another (old) data folder, e.g. after the
   * move from "leitstand" to "Alraune" (from = that folder); outdated = older version than the app's. In both
   * cases remove it in chrome://extensions and reload it from extensionDir. null = fine or not connected.
   */
  extensionReload: { reason: 'other-folder' | 'outdated'; from: string | null } | null
  lastSeenAt: string | null
}

/**
 * Sessions for an extension with this protocol. Older extensions (1) put every tab of a window with
 * chromeWindowId into the "Alraune" group – in tab mode that would be the user's window. They get no window ID there.
 */
export function sessionsForProtocol(sessions: LiveBrowserSession[], protocol: number): LiveBrowserSession[] {
  if (protocol >= 2) return sessions
  return sessions.map((s) => (s.chromeOwnWindow ? s : { ...s, chromeWindowId: null }))
}
