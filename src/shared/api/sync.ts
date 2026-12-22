// Storage location for shared data, keys and sync (src/main/sync/). Mixed into LeitstandApi (src/shared/ipc.ts).
// "Local only" is the default and means: no network traffic, no key dialog – exactly the previous behavior.

export type StorageMode = 'local' | 'storage' | 'server' | 'cloud'

/** "Storage only": where the own devices put their encrypted logs (without secrets) */
export type StoreTarget =
  | { kind: 'folder'; path: string }
  | { kind: 's3'; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; accessKeyId: string }

/** Input when connecting; the S3 secret only goes in (encrypted in the keychain), never back out */
export type StoreTargetInput = StoreTarget | (Extract<StoreTarget, { kind: 's3' }> & { secretAccessKey: string })

export interface StoreStatus {
  target: StoreTarget | null
  /** Interval between two read passes in seconds */
  intervalSec: number
  /** Known own devices in the storage (excluding this one) */
  otherDevices: number
  /** Notes about individual devices (modified, reset, data still missing) */
  warnings: string[]
}

/** After changing the storage location: what is switched back on by itself at the new location, and whether the old one can be emptied */
export interface StorageMigration {
  from: StorageMode
  projects: number
  /** Old storage ("Storage only") can be emptied on request */
  canClearOld: boolean
  oldLabel: string | null
}

export interface StorageSetting {
  mode: StorageMode
  /** Address of the own server (only with mode 'server') */
  url: string | null
}

export type SyncPhase =
  /** Local only: nothing connected */
  | 'off'
  /** Server entered, not yet signed in */
  | 'signed_out'
  /** Sign-in code sent, waiting for input */
  | 'code_sent'
  /** Signed in, but no key on the account yet: set up */
  | 'needs_setup'
  /** Account has a key, this device does not yet: pair or use the recovery key */
  | 'needs_key'
  /** Ready */
  | 'ready'

export interface SyncStatus {
  storage: StorageSetting
  phase: SyncPhase
  /** For the hosted cloud: does the service exist yet (address configured)? */
  cloudAvailable: boolean
  email: string | null
  /** Short ID of the person key (for comparison) */
  identityId: string | null
  deviceName: string
  online: boolean
  lastSyncAt: string | null
  /** Last error in plain language for humans (no raw text) */
  error: string | null
  /** Account scheduled for deletion on the server (grace period): no sync; `error` names the date and how to revoke it */
  deletionPending?: boolean
  /** Projects that are synced across the own devices */
  projects: { id: string; name: string; since: string }[]
  /** Only with "Storage only" */
  store?: StoreStatus | null
  /** Move between storage locations (if one is running) */
  migration?: StorageMigration | null
}

/** Transfer of a synced attachment (encrypted in parts via the sync server) */
export interface SyncTransfer {
  /** Blob ID on the server */
  id: string
  direction: 'up' | 'down'
  projectId: string
  messageId: string
  name: string
  /** Size of the file in bytes */
  size: number
  /** already transferred (bytes, approximately: in whole parts) */
  done: number
  /** pending: waiting · running: in progress · done: finished · skipped: too large, stays local */
  state: 'pending' | 'running' | 'done' | 'cancelled' | 'failed' | 'skipped'
  error: string | null
  /** last change (ISO) */
  updatedAt: string
}

/**
 * Progress when syncing many records (messages, threads, changes to docs/designs) – only reported above a
 * threshold (many entries or a pass takes longer), throttled (src/main/sync/progress.ts)
 */
export interface SyncProgress {
  key: string
  /** Project concerned; null: several or not yet known (shown only in the sync status) */
  projectId: string | null
  direction: 'up' | 'down'
  done: number
  /** null: total unknown (older server, "Storage only" when reading) */
  total: number | null
}

export interface SyncDevice {
  id: string
  name: string
  createdAt: string
  lastSeenAt: string | null
  current: boolean
}

/** verified: signature matches the author's known key · unverifiable: no signature or key unknown · invalid: does not match */
export type AuthorVerdict = 'verified' | 'unverifiable' | 'invalid'

/** Change from another device or another person to a collaboratively edited doc/design */
export interface CollabActivity {
  doc: string
  /** Email according to the change (not signed, display only); null: unknown */
  by: string | null
  at: string
}

export interface MessageAuthors {
  /** Own account; null without sync (then there are no foreign messages) */
  me: string | null
  verdicts: Record<string, AuthorVerdict>
  /** Account → email according to the space's member list (display never from the message itself, the sender writes that) */
  emails: Record<string, string>
}

export interface SyncApi {
  'sync.status': () => SyncStatus
  /** Change the storage location; back to "Local only" only disconnects, local data stays complete */
  'sync.setStorage': (s: StorageSetting) => SyncStatus
  /** Check a server without storing anything; error text or null */
  'sync.checkServer': (url: string) => string | null
  'sync.requestCode': (email: string) => void
  'sync.verifyCode': (code: string) => SyncStatus
  /** Sign-in methods of the configured server ('email', 'oidc' …) */
  'sync.authMethods': () => string[]
  /** Sign-in with a company account: opens the browser, returns the comparison code */
  'sync.oidcStart': () => { userCode: string }
  /** Pick up the sign-in (every 2 s); done = signed in */
  'sync.oidcPoll': () => { done: boolean }
  'sync.oidcCancel': () => void
  /** Generate a new recovery key – the words are available exactly once, only the key is stored */
  'sync.createKey': () => { words: string[] }
  /** Finish setup: words for verification (3 random positions) */
  'sync.confirmKey': (check: Record<number, string>) => SyncStatus
  /** Cancel before confirming: the generated key is discarded */
  'sync.cancelKey': () => void
  /** Save the recovery kit as a PDF (save dialog); only during setup */
  'sync.saveRecoveryPdf': () => boolean
  /** On a new device: restore with the 24 words */
  'sync.restore': (words: string) => SyncStatus
  /** New device: start pairing → text for QR/pasting (the comparison code only comes via pairPoll) */
  'sync.pairStart': () => { text: string; qr: string }
  /** New device: keep waiting → code as soon as the old device has the text; done = paired */
  'sync.pairPoll': () => { done: boolean; code: string | null }
  'sync.pairCancel': () => void
  /** New device: code matches the other device (only then is the answer accepted) */
  'sync.pairConfirm': () => boolean
  /** Old device: check the pairing text (call repeatedly) → comparison code as soon as the new device has answered */
  'sync.pairInspect': (text: string) => { code: string | null; server: string }
  /** Old device: approve after comparing codes */
  'sync.pairApprove': (text: string) => boolean
  'sync.devices': () => SyncDevice[]
  /** Authors in a shared project: own account (to tell apart) and per message the result of checking the signature */
  'sync.messageAuthors': (projectId: string) => MessageAuthors
  'sync.removeDevice': (id: string) => boolean
  /** Sync a project across the own devices (on/off); off = nothing is deleted */
  'sync.setProject': (projectId: string, on: boolean) => SyncStatus
  'sync.now': () => SyncStatus
  /**
   * Transfers of synced attachments: running, waiting, cancelled, failed; recent: plus recently finished ones
   * (overview); projectId: all of this project, including finished ones (display in the history).
   */
  'sync.transfers': (opts?: { projectId?: string; recent?: boolean }) => SyncTransfer[]
  /** Ongoing sync of many entries (above the threshold); live via the 'sync.progress' event */
  'sync.progress': () => SyncProgress[]
  /** Cancel a transfer (it stays put until it is retried) */
  'sync.cancelTransfer': (id: string) => boolean
  /** Retry a cancelled or failed transfer at the next sync */
  'sync.retryTransfer': (id: string) => boolean
  /** Who changed docs/designs of a project elsewhere in the last few minutes (doc: 'doc:<id>' or 'design:<id>') */
  'sync.collabActivity': (projectId: string) => CollabActivity[]
  'sync.signOut': () => SyncStatus
  /** "Storage only": choose a folder via the system dialog (test instances: LEITSTAND_TEST_STORE_DIR, never a dialog) */
  'sync.storeChooseFolder': () => string | null
  /** "Storage only": connect a folder or bucket (checks access, detects an existing storage) */
  'sync.storeConnect': (t: StoreTargetInput) => SyncStatus
  /** "Storage only": interval between two read passes (seconds) */
  'sync.storeInterval': (sec: number) => SyncStatus
  /** Move: empty the old storage ("Storage only") */
  'sync.migrationClearOld': () => SyncStatus
  /** Move: close the note, leave the old location unchanged */
  'sync.migrationDismiss': () => SyncStatus
}
