// IPC channels and types for phase 4: library, docs, scheduled tasks, connectors.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { DownloadFormat } from '../download'
import type { BrowserEngine } from '../browser-engine'
import type { ConnectorSetupInput } from '../connector-setup'
import type { ConnectorUpdate, PasteAddInput, PasteResult } from '../connector-paste'
import type { ModelSizePreview } from '../model3d'
import type { Artifact, HarnessId, PeerDevice, Thread } from '../types'

/** Artifact card in the history (thread, project chat): state, location and, for designs, the boards. */
export interface ArtifactCardInfo {
  id: string
  title: string
  projectId: string
  projectName: string
  kind: Artifact['kind']
  version: number
  isDesign: boolean
  isModel?: boolean
  slides: boolean
  /** Whiteboard: notes, areas and connectors instead of boards; then notes counts. */
  whiteboard?: boolean
  notes?: number
  boards: { id: string; name: string }[]
}

/** Own MCP server (connector) that applies to all harnesses. Only the user enters credentials themselves. */
export interface McpServerSpec {
  /** Unique name, only [a-z0-9_-]. */
  name: string
  /** Several accounts per service: account name given by the user and the common service name (system context). */
  account?: string
  service?: string
  /** sse = old MCP transport (2024-11-05); only works via Leitstand's bridge, harnesses then get http */
  transport: 'http' | 'stdio' | 'sse'
  /** http/sse: URL */
  url?: string
  /** stdio: command and arguments */
  command?: string
  args?: string[]
  /** Headers (http) or environment variables (stdio); values come from the connector storage. */
  headers?: Record<string, string>
  env?: Record<string, string>
}

// ---------- Library ----------

/** Origin of an artifact. thread/coordinator = created in Leitstand, the rest imported. */
export type ArtifactSource = 'thread' | 'coordinator' | 'upload' | 'link' | 'chatgpt' | 'gemini' | 'v0'
/** English labels; show them with t(). */
export const ARTIFACT_SOURCE_LABELS: Record<ArtifactSource, string> = {
  thread: 'Thread',
  coordinator: 'Coordinator',
  upload: 'Upload',
  link: 'Link',
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  v0: 'v0'
}
/** Sources one can choose when importing. */
export const IMPORT_SOURCES: ArtifactSource[] = ['upload', 'link', 'chatgpt', 'gemini', 'v0']

export interface HubArtifact extends Artifact {
  source: ArtifactSource
  /** Source URL for link imports (otherwise null). */
  originUrl: string | null
  commentCount: number
  /** Multi-page design (boards, see hub/design.ts) */
  isDesign?: boolean
  /** 3D model (page with viewer, mesh and source; shared/model3d.ts) */
  isModel?: boolean
}

// ---------- Designs (multi-page artifacts) ----------

export const DESIGN_BOARD_ID_RE = /^[a-z0-9][a-z0-9-]{0,63}$/
/** Pin on a plain HTML page (not a design): stands in place of a board id */
export const PAGE_PIN_BOARD = '_page'
/** Pin on a whiteboard (no boards): x/y in canvas coordinates, anchor = element ID if one was clicked */
export const WHITEBOARD_PIN_BOARD = '_wb'

export interface DesignBoard {
  /** Stable: derived from the name on creation, immutable afterwards */
  id: string
  name: string
  /** Single-level group, e.g. "Onboarding"; null = at the top without a group */
  group: string | null
  width: number
  height: number
  /** Position on its group's canvas; missing = automatically in a row */
  x?: number
  y?: number
  /** Playback: fills the window (e.g. responsive web pages) instead of being fitted at a fixed size */
  fill?: boolean
  /** Playback: prototype – clicks go to the page, links to other boards jump there */
  interactive?: boolean
  /** Locked: cannot be moved or deleted on the canvas */
  locked?: boolean
  /** This board is the design's thumbnail (at most one; otherwise the first) */
  cover?: boolean
  /** Group on the canvas (⌘G): boards and elements with the same ID are selected and moved together */
  cluster?: string
  /**
   * Only in the app's view, never stored: the page has scripts or controls – during playback clicks,
   * keys and the mouse wheel go to it, even without "prototype"
   */
  scripted?: boolean
}

export type DesignShape = 'rect' | 'ellipse' | 'arrow'

/** Fixed colors of sticky notes and areas (whiteboard); missing = yellow */
export type NoteColor = 'yellow' | 'orange' | 'green' | 'blue' | 'purple' | 'pink' | 'gray'
export const NOTE_COLORS: readonly NoteColor[] = ['yellow', 'orange', 'green', 'blue', 'purple', 'pink', 'gray']

/**
 * Free element on the canvas: sticky note, text, shape, pen drawing, area (frame with heading) or
 * connector (line from one element to another, follows when moving).
 */
export interface DesignNote {
  id: string
  group: string | null
  kind: 'note' | 'heading' | 'shape' | 'drawing' | 'frame' | 'connector'
  text: string
  x: number
  y: number
  width: number
  /** Shapes and drawings: height of the frame */
  height?: number
  /** Shapes: rectangle, ellipse or arrow */
  shape?: DesignShape
  /** Drawings: points x0,y0,x1,y1,… relative to x/y; arrow: exactly start and tip */
  points?: number[]
  /** Shapes: fill color (#rrggbb); missing = transparent */
  fill?: string
  /** Shapes and drawings: line color (#rrggbb); missing = text color */
  stroke?: string
  /** Group on the canvas (⌘G), as with boards */
  cluster?: string
  /** Sticky notes and areas: color from the fixed palette */
  color?: NoteColor
  /** Connector: ID of the start and target element; text = label */
  from?: string
  to?: string
}

/**
 * canvas: boards side by side on canvases (app designs); slides: one after another (slides);
 * whiteboard: only notes, areas and connectors on the canvas, without boards
 */
export type DesignMode = 'canvas' | 'slides' | 'whiteboard'

export interface DesignManifest {
  format: 'leitstand-design'
  version: 1
  title: string
  mode?: DesignMode
  boards: DesignBoard[]
  notes?: DesignNote[]
}

export const DESIGN_BOARD_GAP = 120

/** Old HTML draft in the editing surface: one page under this board ID until the first change converts it */
export const DRAFT_BOARD_ID = 'seite'

/** Position of every board on its canvas: stored position or automatically to the right of the previous one. */
export function designLayout(boards: DesignBoard[]): Map<string, { x: number; y: number }> {
  const out = new Map<string, { x: number; y: number }>()
  for (const g of designGroups(boards)) {
    let right = 0
    for (const b of g.boards) {
      if (b.x !== undefined && b.y !== undefined) {
        out.set(b.id, { x: b.x, y: b.y })
        right = Math.max(right, b.x + b.width + DESIGN_BOARD_GAP)
      }
    }
    for (const b of g.boards) {
      if (out.has(b.id)) continue
      out.set(b.id, { x: right, y: 0 })
      right += b.width + DESIGN_BOARD_GAP
    }
  }
  return out
}

/**
 * For looking only (design on another computer): canvases nobody has arranged yet wrap into rows, so that many boards stay
 * recognizable at a glance. Arranged ones and those with notes stay as they are.
 */
export function designOverviewLayout(boards: DesignBoard[], notes: DesignNote[] = []): Map<string, { x: number; y: number }> {
  const out = designLayout(boards)
  for (const g of designGroups(boards)) {
    if (g.boards.some((b) => b.x !== undefined && b.y !== undefined) || notes.some((n) => (n.group ?? null) === g.group)) continue
    const width = Math.max(...g.boards.map((b) => b.width)) + DESIGN_BOARD_GAP
    const height = Math.max(...g.boards.map((b) => b.height)) + DESIGN_BOARD_GAP
    // Overall a little wider than high, like the area it is shown in
    const columns = Math.max(1, Math.ceil(Math.sqrt((g.boards.length * height * 1.2) / width)))
    // Titles keep their size on screen: the wider the overview, the more room they need between the rows
    const row = height - DESIGN_BOARD_GAP + Math.max(DESIGN_BOARD_GAP, (columns * width) / 16)
    g.boards.forEach((b, i) => out.set(b.id, { x: (i % columns) * width, y: Math.floor(i / columns) * row }))
  }
  return out
}

/** Boards by group in manifest order, ungrouped first – same order in overview and page list. */
export function designGroups(boards: DesignBoard[]): { group: string | null; boards: DesignBoard[] }[] {
  const out: { group: string | null; boards: DesignBoard[] }[] = []
  const none = boards.filter((b) => !b.group)
  if (none.length) out.push({ group: null, boards: none })
  for (const b of boards) {
    if (!b.group) continue
    const g = out.find((x) => x.group === b.group)
    if (g) g.boards.push(b)
    else out.push({ group: b.group, boards: [b] })
  }
  return out
}

export interface DesignView {
  artifactId: string
  title: string
  version: number
  /** false = older version (view only) */
  current: boolean
  manifest: DesignManifest
  /** Old HTML draft, shown as one board (DRAFT_BOARD_ID); the first change converts it into a design */
  draft?: boolean
  /** Project of the design (display "Also being edited by …") */
  projectId?: string
  /** Shared project, permissions per artifact: only read or comment here (current is then false) */
  locked?: 'viewer' | 'commenter'
  /** Only in the response to a change: it was based on an outdated state and was merged */
  merge?: DesignMergeInfo
}

/**
 * As with Claude depending on the kind of document: a plain HTML page (overview, report, data) or a design made of exactly
 * one window-filling page opens as a full, scrollable page. Canvas only for designs with fixed boards, several
 * boards, slides and whiteboards.
 */
export function designOpensAsPage(v: DesignView): boolean {
  if (v.draft) return true
  const m = v.manifest
  return (!m.mode || m.mode === 'canvas') && m.boards.length === 1 && !!m.boards[0]?.fill && !m.notes?.length
}

/** Merging a change based on an outdated state (same rules as in sync, docs/CRYPTO.md) */
export interface DesignMergeInfo {
  /** Version the change was based on */
  from: number
  /** The same board or element changed on both sides: one version applies as a whole */
  conflicts: { kind: 'title' | 'mode' | 'board' | 'note'; id: string; label: string; kept: 'mine' | 'theirs' }[]
  /** Board HTML that both sides changed (merged character by character) */
  mergedHtml: string[]
  /** Boards whose stored HTML now differs from what was sent (reload the editor) */
  rebased: string[]
}

export interface DesignBoardInput {
  name: string
  group?: string | null
  html: string
  width?: number
  height?: number
}

export interface DesignChange {
  /** Replace board contents; baseHtml: text this version started from (board editor after a merge) */
  setHtml?: { id: string; html: string; baseHtml?: string }[]
  /** New boards; after = board ID after which they are inserted (otherwise at the end); x/y = position on the canvas */
  add?: (DesignBoardInput & { after?: string; x?: number; y?: number })[]
  /** Rename, group, size, position on the canvas */
  update?: { id: string; name?: string; group?: string | null; width?: number; height?: number; x?: number; y?: number; fill?: boolean; interactive?: boolean; locked?: boolean; cover?: boolean; cluster?: string | null }[]
  /** Replace all notes and headings (width optional) */
  notes?: (Omit<DesignNote, 'width'> & { width?: number })[]
  mode?: DesignMode
  /** State the change is based on: if the design has moved on in the meantime, a three-way merge is done (as in sync) */
  baseVersion?: number
  /** Editor: append to the own version saved shortly before (same note, ≤ 10 min) instead of creating a new one */
  amend?: boolean
  /** New order (all or some of the IDs; the rest follows in the old order) */
  order?: string[]
  remove?: string[]
  duplicate?: { id: string; name?: string }[]
  title?: string
}

export interface ArtifactVersion {
  id: string
  artifactId: string
  version: number
  kind: Artifact['kind']
  /** Path relative to the artifact folder, or URL for kind=link. */
  path: string
  note: string | null
  createdAt: string
  /** Who created it: "You", harness name or "Coordinator"; null = unknown (older versions) */
  author: string | null
  /** What changed compared to the previous version (for designs determined from the boards), otherwise the note */
  summary: string | null
  /** Restoration: from which version */
  restoredFrom: number | null
}

/** Content of an (older) version for the preview. */
export interface ArtifactVersionPreview {
  kind: Artifact['kind']
  /** html/markdown: finished HTML for a sandboxed iframe (srcdoc). */
  html?: string
  /** Design: address of this version's overview in the sandboxed scheme (boards relative to it). */
  designUrl?: string
  /** 3D model: address of this version in the sandboxed scheme (it needs its scripts). */
  modelUrl?: string
  /** markdown: the source, if it lies next to the preview page (rendered as in the chat). */
  markdown?: string
  /** image: data-URL. */
  dataUrl?: string
  /** link: URL. */
  url?: string
  /** File name for kind=file without a preview (for .pdf the UI shows the PDF viewer). */
  fileName?: string
  /** .csv/.tsv: raw text (beginning of the file) for the table preview. */
  csv?: string
  /** csv: the file was larger and is truncated. */
  csvTruncated?: boolean
}

/** Library entry with preview details (block 5). */
export interface LibraryItem extends HubArtifact {
  projectName: string
  /** Creating thread (if any): title and harness for logo and filter. */
  threadTitle: string | null
  threadHarness: HarnessId | null
  /** File name of the main file (for Markdown the .md source), null for links. */
  fileName: string | null
  /** Short text excerpt for Markdown/text files (otherwise null). */
  excerpt: string | null
  /** Files of the current version are missing from the data folder. */
  missing: boolean
}

/** Hit of the content search: excerpt around the match. */
export interface LibrarySearchHit {
  artifactId: string
  snippet: string
}

/** Pinned library entry (artifact ID or "doc:<id>"); title and project currently come from the DB. */
export interface LibraryPin {
  key: string
  title: string
  projectId: string
  /** Content kind from the UI (LibraryType). */
  type: string
  at: string
}

/** Pinned items and folder assignment (entry → folder name), stored in settings and moving along on device switch. */
export interface LibraryPrefs {
  pins: LibraryPin[]
  folders: Record<string, string>
}

/** Result of hub.artifacts.delete. */
export interface ArtifactDeleteResult {
  /** The own artifact folder <dataDir>/artifacts/<project>/<artifact> was removed. */
  removedFiles: boolean
  /** Files that might belong to the artifact but were deliberately not deleted (only reported). */
  keptPaths: string[]
}

export interface ArtifactComment {
  id: string
  artifactId: string
  version: number
  body: string
  /** Where the comment went: to the creating thread or into the project chat. */
  deliveredTo: 'thread' | 'chat' | null
  threadId: string | null
  error: string | null
  createdAt: string
  /** Pin on a design board (position in px in the board document), otherwise null */
  pin: CommentPin | null
  /** Resolved (by you or the harness), with the harness's note */
  resolvedAt: string | null
  resolution: string | null
  /** Reply to this comment (thread at the pin); null = the comment itself */
  parentId: string | null
  /** Who wrote: you or the harness (via design_reply_comment) */
  author: 'user' | 'harness'
  /** Collected, not yet sent (goes out bundled with "Send all") */
  draft: boolean
  /** Shared projects: account and email of the author (null = created here, not yet synced) */
  by: CommentAuthor | null
  /** Own comment (may be edited and deleted) */
  own: boolean
  /** Deletion allowed: own comment or owner/admin in the shared project */
  canDelete: boolean
  editedAt: string | null
}

export interface CommentAuthor { account: string; email: string | null }

export interface CommentPin {
  board: string
  x: number
  y: number
  /** data-ls-id of the element – only a hint, the harness may rewrite the board */
  anchor?: string | null
  /** Readable description of the element, e.g. h1 "Welcome back" */
  target?: string | null
}

// ---------- Docs ----------

export interface HubDoc {
  id: string
  projectId: string
  title: string
  content: string
  version: number
  openComments: number
  createdAt: string
  updatedAt: string
}

export interface HubDocVersion {
  id: string
  docId: string
  version: number
  title: string
  content: string
  author: string
  createdAt: string
}

export interface HubDocComment {
  id: string
  docId: string
  /** Version of the doc when commenting. */
  version: number
  /** Anchor: quoted text passage. Empty = comment on the whole doc. */
  quote: string
  body: string
  resolved: boolean
  /** Sent to this thread (or null). */
  threadId: string | null
  sentAt: string | null
  createdAt: string
  /** Reply to this comment; null = the comment itself */
  parentId: string | null
  by: CommentAuthor | null
  own: boolean
  canDelete: boolean
  editedAt: string | null
}

// ---------- Scheduled tasks ----------

export type ScheduleFrequency = 'daily' | 'weekly' | 'interval'
/** coordinator: task into the project chat; thread: a new thread per run; followup: message to an existing thread. */
export type ScheduleMode = 'coordinator' | 'thread' | 'followup'

/** Shortest interval for frequency=interval (minutes). */
export const SCHEDULE_MIN_INTERVAL_MINUTES = 5

export interface ScheduleInput {
  id?: string
  /** ID for a new task. Trying again after a lost answer overwrites the first attempt instead of creating a second task. */
  newId?: string
  projectId: string
  title: string
  frequency: ScheduleFrequency
  /** Local time HH:MM. */
  time: string
  /** Weekdays 0 = Sunday … 6 = Saturday; only for weekly. */
  weekdays: number[]
  /** Only for interval: interval in minutes (at least SCHEDULE_MIN_INTERVAL_MINUTES). */
  intervalMinutes?: number | null
  mode: ScheduleMode
  /** Only for mode=followup: the thread that receives the task as a message each time. */
  targetThreadId?: string | null
  prompt: string
  /** Only mode=thread; empty = the router decides. */
  harness?: HarnessId | null
  model?: string | null
  enabled?: boolean
}

export interface ScheduledTask extends Required<Omit<ScheduleInput, 'id' | 'newId' | 'harness' | 'model' | 'intervalMinutes' | 'targetThreadId'>> {
  id: string
  intervalMinutes: number | null
  targetThreadId: string | null
  /** Title of the target thread (mode=followup); null if it has been deleted. */
  targetThreadTitle: string | null
  /** Who created the task: null = user in the library, otherwise e.g. 'thread:<id>' or 'coordinator'. */
  createdBy: string | null
  harness: HarnessId | null
  model: string | null
  nextRunAt: string | null
  lastRunAt: string | null
  /** For mode=thread: the most recently started thread. */
  lastThreadId: string | null
  lastStatus: 'ok' | 'error' | null
  lastError: string | null
  createdAt: string
  updatedAt: string
}

/** This computer in ScheduleDevice.id and wherever a device is asked for */
export const SCHEDULE_HERE = 'here'

export interface HostedTask extends ScheduledTask {
  projectName: string
  /** The project runs on this other computer right now: the task keeps its own computer and is paused until the project is back or the task moves. */
  waitsFor: string | null
}

/** Scheduled tasks of one computer, as it tells the user's other computers */
export interface ScheduleHost {
  /** Times of day apply in this time zone */
  timeZone: string
  /** Projects that run there, i.e. where a task can run */
  projects: { id: string; name: string }[]
  tasks: HostedTask[]
}

/** ready = can be changed; offline = last known state; outdated = version there doesn't know this yet; off = control by other computers is turned off there */
export type ScheduleDeviceState = 'ready' | 'offline' | 'outdated' | 'off'

export interface ScheduleDevice extends ScheduleHost {
  /** SCHEDULE_HERE or the ID of the other computer */
  id: string
  name: string
  state: ScheduleDeviceState
}

// ---------- Connectors ----------

/** Header/environment variable in the UI: the value is never returned, only whether one is set. */
export interface MaskedEntry {
  key: string
  hasValue: boolean
}

/**
 * Where a connector comes from. verified: publisher checked by the MCP registry (domain or GitHub account) –
 * everything else is unverified. kind 'source' is reserved for own sources (section "Sources").
 */
export interface ConnectorOrigin {
  kind: 'registry' | 'source' | 'manual' | 'import' | 'device'
  /** Registry name, source, program ("Claude Code") or device */
  label?: string
  verified: boolean
}

export interface ConnectorView {
  id: string
  name: string
  /** Account name given by the user ("Privat"); '' = none. */
  account: string
  /** Common base name of the accounts that belong together; '' = stands alone. */
  service: string
  transport: 'http' | 'stdio' | 'sse'
  url: string | null
  command: string | null
  args: string[]
  enabled: boolean
  headers: MaskedEntry[]
  env: MaskedEntry[]
  status: 'unknown' | 'ok' | 'error'
  statusDetail: string | null
  tools: string[]
  /** Tools with description, write flag and estimated context cost (since the last check). */
  toolInfo: ConnectorTool[]
  /** Turned-off tools: harnesses do not see them, calls are blocked. */
  disabledTools: string[]
  /** Harnesses that do not get this connector. */
  offHarnesses: string[]
  checkedAt: string | null
  createdAt: string
  updatedAt: string
  /** Sign-in: none/static headers or OAuth (sign-in in the browser). Missing in old data = 'none'. */
  auth?: ConnectorAuth
  /** Only with auth 'oauth': state without secrets. */
  oauth?: ConnectorOAuthState
  /** 'all' = in all projects (except offIn), 'only' = only in onlyIn. 'Ohne Projekt' (prj_inbox) counts like a project. */
  scope: ConnectorScope
  onlyIn: string[]
  offIn: string[]
  /** Taken over on device switch without credentials: from which device. Turning on/checking only after confirmation. */
  handoffFrom?: string | null
  /** Values in address/arguments that were cleared in the process (enter them again). */
  handoffMasked?: string[]
  /** The credentials came along; only the release is missing (the computer does not let others control it). */
  handoffComplete?: boolean
  /** Other computers it still has to be added on. */
  pending?: ConnectorPending[]
  /** Origin; missing for connectors from before this field existed. */
  origin?: ConnectorOrigin
}

/**
 * Why a connector is not on another computer yet. check = it does not work here, signIn = not signed in here yet, confirm = the
 * sign-in for that computer is open in the browser, ask = that sign-in has not been made or skipped yet, unpaired = the user has not confirmed the code here, unpairedThere = not over there.
 */
export interface ConnectorPending {
  device: string
  deviceId: string
  reason: 'offline' | 'outdated' | 'failed' | 'unpaired' | 'unpairedThere' | 'check' | 'signIn' | 'confirm' | 'ask'
}
/** Chosen from another computer's list, not arrived yet. */
export interface ConnectorWanted {
  device: string
  deviceId: string
  titles: string[]
}
/** An existing connector the other computer does not have. */
export interface ConnectorOffer {
  id: string
  title: string
  /** Needs a sign-in of its own over there */
  signIn: boolean
  /** Title of one that could be the same */
  maybe: string | null
  /** Another connector has this name there, so it gets a number */
  nameTaken: boolean
}
export interface ConnectorComparison {
  /** Otherwise why the other computer cannot be asked */
  state: 'ready' | 'offline' | 'outdated' | 'failed' | 'unpaired' | 'unpairedThere'
  toThere: ConnectorOffer[]
  toHere: ConnectorOffer[]
  /** On both already; different = with other values, both stay as they are */
  both: number
  different: string[]
  /** false = the other computer hands nothing out by itself ("Control from phone and other computers" is off there) */
  open: boolean
}
/** What the user has ticked */
export interface ConnectorBring {
  /** IDs here */
  toThere: string[]
  /** IDs there, with the title to show while they are on their way */
  toHere: { id: string; title: string }[]
}
export interface ConnectorBrought {
  done: number
  /** Follow as soon as both are connected */
  waiting: number
  /** Still need a sign-in, one after the other. deviceId = for that computer, null = for this one */
  signIns: { id: string; title: string; deviceId: string | null }[]
}

/** What became of it on the computers that were reachable. */
export interface ConnectorShareResult {
  device: string
  result: 'added' | 'exists'
}

/** Settings key of the takeover note (device switch, handoff/library.ts). */
export const connectorHandoffNoteKey = (connectorId: string): string => `connectors.handoffNote.${connectorId}`
/** Settings key: package pinned when pasting (connector-paste.ts), basis for the update notice. */
export const connectorPinKey = (connectorId: string): string => `connectors.pin.${connectorId}`
export interface ConnectorHandoffNote {
  from: string
  at: string
  /** Names of the source's headers/environment variables – values never move. */
  headers: string[]
  env: string[]
  /** Values in address/arguments that looked like credentials and were cleared (e.g. "?api_key", "--token"). */
  masked?: string[]
  /** Nothing is missing, it only has to be released. */
  complete?: boolean
}

export type ConnectorScope = 'all' | 'only'

export interface ConnectorTool {
  name: string
  description: string
  /** Changes something (according to MCP, readOnlyHint not set); destructive: deletes or overwrites. */
  writes: boolean
  destructive: boolean
  /** Estimated tokens the tool description takes up in the context (characters / 4). */
  tokens: number
}

/** Where connectors are chosen in the plus menu: existing thread, draft of a new chat, project coordinator. */
export type ConnectorPick = { kind: 'thread'; threadId: string } | { kind: 'draft'; projectId: string; harness?: string | null } | { kind: 'coordinator'; projectId: string }

/** Agent Skills specification: lowercase letters, digits, hyphens, at most 64 characters. */
export const SKILL_NAME_RE = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/

/** Skill of the Leitstand library (folder with SKILL.md). */
export interface SkillView {
  name: string
  description: string
  /** Origin: 'own' (created by the user) or the CLI it was taken over from. */
  source: string
  enabled: boolean
  offHarnesses: string[]
  /** Permanently in the context (name + description), estimated. */
  tokens: number
  files: number
  missing: boolean
  updatedAt: string
}

export interface SkillInput {
  name: string
  description: string
  body: string
  /** When editing: previous name (rename). */
  originalName?: string
}

/** Found in the CLIs' skill folders. */
export interface SkillCandidate {
  path: string
  source: string
  name: string
  description: string
  exists: boolean
  problem: string | null
}

export interface SkillPickItem {
  name: string
  description: string
  on: boolean
  unavailable: string | null
  tokens: number
}

export interface PluginComponents {
  skills: number
  commands: number
  agents: number
  /** Hooks run commands without asking. */
  hooks: boolean
  mcp: boolean
  lsp: boolean
}

/** Hooks, MCP or LSP servers: Claude Code starts commands without asking when loading. */
export const pluginRunsCommands = (c: PluginComponents): boolean => c.hooks || c.mcp || c.lsp
/** Reasons for the marking in the UI. */
export const pluginCommandKinds = (c: PluginComponents): string[] => [c.hooks && 'Hooks', c.mcp && 'MCP-Server', c.lsp && 'LSP-Server'].filter((x): x is string => !!x)

/** Plugin in Claude Code format in the Leitstand library. */
export interface PluginView {
  /** <name>@<marketplace> as in Claude Code */
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  origin: string
  enabled: boolean
  offHarnesses: string[]
  components: PluginComponents
  missing: boolean
  updatedAt: string
  /** only right after installation: manifest name differs from the entry */
  warning?: string
}

/** What an update of the marketplace catalog would change (installed plugins stay until you update them). */
export interface MarketplaceChanges {
  added: string[]
  removed: string[]
  changed: { name: string; from: string | null; to: string | null }[]
}

export interface MarketplaceCheck {
  at: string
  changes: MarketplaceChanges | null
  error: string | null
}

/** Skill in a source (skills/<name>/SKILL.md). */
export interface SourceSkillDef {
  name: string
  description: string
}
/** Connector in a source (.mcp.json). Placeholders like ${TOKEN} arrive as value null. */
export interface SourceConnectorDef {
  name: string
  description: string
  transport: 'http' | 'stdio' | 'sse'
  url: string | null
  command: string | null
  args: string[]
  headers: { key: string; value: string | null }[]
  env: { key: string; value: string | null }[]
}
/** Preview before adding a source; token is valid for 15 min. */
export interface SourcePreview {
  token: string
  name: string
  description: string
  source: string
  plugins: { name: string; description: string }[]
  skills: SourceSkillDef[]
  connectors: SourceConnectorDef[]
}
export interface SourceSkill extends SourceSkillDef {
  source: string
  installed: boolean
}
export interface SourceConnector extends SourceConnectorDef {
  source: string
  installed: boolean
}

export interface MarketplaceView {
  name: string
  description: string
  /** owner/repo, Git address or "local" */
  source: string
  canUpdate: boolean
  origin: string
  plugins: number
  /** Skills (skills/<name>/SKILL.md) and connectors (.mcp.json) in the source */
  skills: number
  connectors: number
  missing: boolean
  updatedAt: string
  /** can be checked in the background (https source); SSH sources only on click, so that no key dialog opens by itself */
  autoCheck: boolean
  /** last check for changes, null = not yet checked */
  check: MarketplaceCheck | null
  /** only right after takeover: name in Claude Code differs from the name in the repo */
  warning?: string
}

export interface MarketplaceEntry {
  marketplace: string
  name: string
  description: string
  category: string | null
  version: string | null
  author: string | null
  homepage: string | null
  sourceKind: string
  /** pinned state (tag/branch, commit, npm version, checksum) */
  pin: string | null
  /** entry runs this command when installing (only after confirmation) */
  command: string | null
  supported: boolean
  installed: boolean
  /** installed, but the catalog names a different version */
  updateAvailable: { from: string | null; to: string | null } | null
  /** manifest name differs from the entry name (only checkable for sources in the marketplace) */
  nameWarning: string | null
}

export interface MarketplaceCandidate {
  name: string
  source: string
  plugins: number
  exists: boolean
  problem: string | null
}

export interface PluginCandidate {
  id: string
  name: string
  marketplace: string
  version: string | null
  description: string
  exists: boolean
  problem: string | null
}

export interface PluginPickItem {
  id: string
  name: string
  on: boolean
  unavailable: string | null
  /** without skills: only takes effect in Claude Code */
  onlyClaude: boolean
}

/** Connector in a thread: active in the project, allowed for this harness, on/off in the thread. */
export interface ThreadConnector {
  id: string
  name: string
  account: string
  service: string
  on: boolean
  /** Reason why it is not available here (harness excluded, broken …). */
  unavailable: string | null
  tokens: number
  tools: number
}

export interface ProjectConnector {
  connector: ConnectorView
  /** Applies in this project (the global "active" switch comes on top). */
  inProject: boolean
}

export type ConnectorAuth = 'none' | 'oauth'
/**
 * Where the OAuth client comes from. auto = order of the MCP specification (own client data → published
 * identity, if the server accepts it → dynamic registration). own = own client ID is mandatory.
 */
export type ConnectorClientMode = 'auto' | 'published' | 'dynamic' | 'own'
/** Settings key: https address of the client ID metadata document (published identity); empty = skipped. */
export const CONNECTOR_CLIENT_METADATA_URL_KEY = 'connectors.clientMetadataUrl'
/** Maximum number of headers per connector (as in Claude). */
export const MAX_CONNECTOR_HEADERS = 4

export interface ConnectorOAuthState {
  signedIn: boolean
  /** Expiry of the access token (refreshed automatically beforehand as long as a refresh token exists). */
  expiresAt: string | null
  hasRefreshToken: boolean
  /** Authorization server (issuer), if known. */
  issuer: string | null
  /** Own client ID (server without dynamic registration); otherwise null. */
  clientId: string | null
  clientMode: ConnectorClientMode
  /** A secret is stored for the own client ID (value never visible). */
  hasClientSecret: boolean
  /** Redirect address for an own client ID (to enter at the provider). */
  redirectUrl: string | null
  /** Last error (e.g. refresh failed → sign in again). */
  error: string | null
}

/** An MCP server found in a CLI configuration (preview; values only masked). */
export interface ConnectorImportCandidate {
  /** Stable per source/location/name, for importApply. */
  id: string
  source: 'claude-code' | 'codex' | 'gemini' | 'opencode' | 'grok'
  /** Where found, e.g. "~/.claude.json (global)" or "Project …/.mcp.json". */
  origin: string
  /** Name in the source */
  originalName: string
  /** Suggested Leitstand name */
  name: string
  transport: 'http' | 'stdio' | 'sse' | 'unknown'
  url: string | null
  command: string | null
  /** Arguments, secret-looking ones masked */
  args: string[]
  headers: { key: string; masked: string; resolved: boolean }[]
  env: { key: string; masked: string; resolved: boolean }[]
  /** 'new' = can be taken over, 'duplicate' = same server already present, 'unsupported' = cannot be taken over */
  status: 'new' | 'duplicate' | 'unsupported'
  /** For duplicate: name of the existing connector or id of the same candidate from another source. */
  duplicateOf: string | null
  /** For duplicate: true = same server only in another source of this scan (no connector yet) – may be taken over instead. */
  duplicateInScan?: boolean
  warnings: string[]
}

/** Input for a catalog entry: header (remote server) or environment variable (package). */
export interface CatalogInputField {
  name: string
  description: string
  required: boolean
  secret: boolean
  default: string | null
  target: 'header' | 'env'
  /** Template with a placeholder, e.g. "Bearer {api_key}": only the placeholder is entered. */
  template: string | null
  /** Fixed value from the registry (no input). */
  fixed: string | null
}

/** One installation route of a catalog entry. */
export interface CatalogOption {
  id: string
  kind: 'remote' | 'package'
  /** Packages only: npm, pypi, oci … */
  registryType?: string
  identifier?: string
  label: string
  url: string | null
  command: string | null
  args: string[]
  version: string | null
  inputs: CatalogInputField[]
  /** Remote server is on the publisher's verified domain. */
  fromPublisher: boolean
  /** Set if Leitstand cannot set up this route itself (reason). */
  unsupported: string | null
}

/** Entry from the official MCP registry. */
export interface CatalogEntry {
  id: string
  /** Registry name, e.g. com.notion/mcp */
  name: string
  title: string
  description: string
  version: string | null
  /** Publisher according to the namespace (domain or GitHub account, verified by the registry). */
  publisher: string
  publisherKind: 'domain' | 'github' | 'other'
  repository: string | null
  website: string | null
  options: CatalogOption[]
}

export interface CatalogPage {
  entries: CatalogEntry[]
  nextCursor: string | null
}

export interface CatalogInstallInput {
  registryName: string
  version?: string | null
  /** id of one of the entry's options; Leitstand resolves it itself from the registry. */
  optionId: string
  /** Values for option.inputs (name → value). */
  values: Record<string, string>
  /** Own connector name (otherwise from the registry name). */
  name?: string
  /** Account name; if the entry is already connected, this becomes another account of it. */
  account?: string
}

/** Another account for an existing connector: same server and settings, its own sign-in and values. */
export interface ConnectorAccountInput {
  /** Connector whose server the new account uses. */
  id: string
  /** Name of the new account. */
  account: string
  /** Also name the existing connection (only if it has no name yet). */
  currentAccount?: string
  /** stdio: changed arguments (otherwise as in the existing connection). */
  args?: string[]
  /** Headers or environment variables; empty value = same as the existing connection. */
  values?: { key: string; value?: string | null }[]
}

export interface ConnectorImportResult {
  imported: ConnectorView[]
  skipped: { id: string; reason: string }[]
}

export interface ConnectorInput {
  id?: string
  name: string
  /** Account name; missing = unchanged (new: none). */
  account?: string
  transport: 'http' | 'stdio' | 'sse'
  url?: string | null
  command?: string | null
  args?: string[]
  enabled?: boolean
  /** value undefined/null = keep the existing value; entries that are missing are deleted. */
  headers?: { key: string; value?: string | null }[]
  env?: { key: string; value?: string | null }[]
  /** http only: sign-in via OAuth. Missing = unchanged (new: 'none'). */
  auth?: ConnectorAuth
  /** OAuth only: own client ID if the server offers no dynamic registration (empty = dynamic). */
  oauthClientId?: string | null
  /** OAuth with own client ID only: client secret (confidential clients). undefined = keep, null/empty = delete. */
  oauthClientSecret?: string | null
  /** OAuth only: origin of the client. Missing = unchanged (new: 'auto'; with a client ID always 'own'). */
  oauthClientMode?: ConnectorClientMode
}

/** File under .leitstand/artifacts/ in a thread's working folder (drop location for harnesses without Leitstand tools). */
export interface WorkdirArtifactFile {
  /** Path relative to the working folder, e.g. .leitstand/artifacts/bericht.html */
  relPath: string
  size: number
  modifiedAt: string
  /** Already imported artifact from exactly this file, otherwise null. */
  artifactId: string | null
  /** Content matches the current version of the artifact. */
  upToDate: boolean
}

export interface HubApi {
  'hub.artifacts.list': (projectId: string | null) => HubArtifact[]
  /** File dialog; htmlOnly restricts to .html/.htm. */
  'hub.artifacts.pickFile': (opts?: { htmlOnly?: boolean }) => string | null
  'hub.artifacts.importFile': (input: { projectId: string; filePath: string; title?: string; source?: ArtifactSource }) => HubArtifact
  'hub.artifacts.importLink': (input: { projectId: string; url: string; title?: string; source?: ArtifactSource }) => HubArtifact
  'hub.artifacts.setSource': (artifactId: string, source: ArtifactSource) => HubArtifact
  'hub.artifacts.versions': (artifactId: string) => ArtifactVersion[]
  'hub.artifacts.uploadVersion': (artifactId: string, filePath: string, note?: string) => HubArtifact
  /** Creates a new version exactly when the content really changes (otherwise everything stays as it is). */
  'hub.artifacts.restoreVersion': (artifactId: string, version: number) => HubArtifact
  /** Design: bring boards of an older version into the current state as new boards (replaces nothing). */
  'hub.design.addFromVersion': (artifactId: string, version: number) => DesignView
  'hub.artifacts.versionPreview': (artifactId: string, version: number) => ArtifactVersionPreview
  /** Bytes of a PDF artifact for the view with comment pins (at most 64 MB). */
  'hub.artifacts.pdfData': (artifactId: string, version?: number) => Uint8Array
  'hub.artifacts.comments': (artifactId: string) => ArtifactComment[]
  'hub.artifacts.comment': (artifactId: string, body: string, pin?: CommentPin, opts?: { draft?: boolean }) => ArtifactComment
  /** Reply in a comment's thread; goes to the harness */
  'hub.artifacts.replyComment': (commentId: string, body: string) => ArtifactComment
  /** Send collected comments as a bundle; count or error (then they stay collected) */
  'hub.artifacts.sendDrafts': (artifactId: string) => { sent: number; error: string | null }
  /** Discard a collected (not yet sent) comment */
  'hub.artifacts.discardDraft': (commentId: string) => void
  /** Mark as resolved or reopen (sends nothing to the harness) */
  'hub.artifacts.resolveComment': (commentId: string, resolved: boolean) => ArtifactComment
  /** Change one's own comment (author only) */
  'hub.artifacts.editComment': (commentId: string, body: string) => ArtifactComment
  /** Delete a comment including replies (author; in shared projects also owner/admin) */
  'hub.artifacts.deleteComment': (commentId: string) => void
  /** Send an undelivered comment again to the thread or project chat */
  'hub.artifacts.resendComment': (commentId: string) => ArtifactComment
  /** null if the artifact is not a design */
  'hub.design.get': (artifactId: string, version?: number, asDraft?: boolean) => DesignView | null
  'hub.design.change': (artifactId: string, change: DesignChange, note: string) => DesignView
  /** Convert an old HTML draft into a single-page design as a new version */
  'hub.design.convert': (artifactId: string) => HubArtifact
  /** Source of a board ("Code" tab), also from older versions */
  'hub.design.boardHtml': (artifactId: string, boardId: string, version?: number) => string
  /** A board as PNG; null = cancelled */
  'hub.design.exportBoard': (artifactId: string, boardId: string, version?: number) => string | null
  /** Target for "Discuss in chat": the design's thread, otherwise the project chat */
  'hub.design.chatTarget': (artifactId: string) => { projectId: string; threadId: string | null; title: string }
  /** Task "new page" to the design's thread or the project chat */
  'hub.design.requestBoard': (artifactId: string, input: { name: string; group: string | null; brief: string }) => ArtifactComment
  /** Files under .leitstand/artifacts/ in the thread's working folder. */
  'hub.artifacts.workdirList': (threadId: string) => WorkdirArtifactFile[]
  /** Import a file as an artifact; already imported → new version. */
  'hub.artifacts.adoptWorkdir': (threadId: string, relPath: string) => HubArtifact
  /** Library with preview details (all non-archived projects), newest first. */
  'hub.artifacts.library': () => LibraryItem[]
  /** Full-text search in the text content (Markdown, text, HTML without tags); the UI filters the title itself. */
  'hub.artifacts.searchText': (query: string) => LibrarySearchHit[]
  /** Data for the artifact card in the history; null = deleted. */
  'hub.artifacts.card': (artifactId: string) => ArtifactCardInfo | null
  /** Sliders of a 3D model: whether its sizes can be changed here */
  'hub.models.resizable': (artifactId: string) => boolean
  /** Builds the model with other sizes without saving it */
  'hub.models.previewSizes': (artifactId: string, sizes: Record<string, number>) => ModelSizePreview
  /** Saves the sizes as a new version; dropped = load tests that no longer fit */
  'hub.models.saveSizes': (artifactId: string, sizes: Record<string, number>) => { version: number; dropped: number }
  /** Thumbnail as a data URL (any kind, rendered on first display); null = none → icon of the kind. */
  /** changed: for designs, the board changed in this version instead of the title board (version list) */
  'hub.artifacts.thumbnail': (artifactId: string, version?: number, changed?: boolean) => string | null
  'hub.artifacts.rename': (artifactId: string, title: string) => HubArtifact
  /** Deletes only the DB entry and the own artifact folder in the data folder, never project files. */
  'hub.artifacts.delete': (artifactId: string) => ArtifactDeleteResult
  /** Download in a format: save dialog, or with toProjectFolder into the project's `Exporte` folder. null = cancelled. */
  'hub.artifacts.download': (artifactId: string, format: DownloadFormat | null, opts?: { version?: number; toProjectFolder?: boolean }) => string | null
  /** All artifacts of a project as one ZIP (save dialog); null on cancel. */
  'hub.projects.downloadZip': (projectId: string) => string | null
  /** To the clipboard: text/HTML source, image or link. */
  'hub.artifacts.copy': (artifactId: string) => 'text' | 'image' | 'link'
  /** Show the current version file in the Finder (links: error). */
  'hub.artifacts.reveal': (artifactId: string) => void
  /** Move into another project; files in the own artifact folder move along. */
  'hub.artifacts.move': (artifactId: string, projectId: string) => HubArtifact
  /** Copy with all versions and files, title "<Title> (copy)", same project and same source. */
  'hub.artifacts.duplicate': (artifactId: string) => HubArtifact

  'hub.docs.list': (projectId: string) => HubDoc[]
  'hub.docs.create': (projectId: string, title: string) => HubDoc
  /** baseVersion: version the editing started from – if the doc is newer by now (e.g. edited collaboratively),
   *  both changes to the text are merged instead of overwriting the newer version */
  'hub.docs.save': (docId: string, patch: { content?: string; title?: string; baseVersion?: number }) => HubDoc
  'hub.docs.versions': (docId: string) => HubDocVersion[]
  'hub.docs.restore': (docId: string, version: number) => HubDoc
  'hub.docs.comments': (docId: string) => HubDocComment[]
  'hub.docs.comment': (input: { docId: string; quote: string; body: string; threadId?: string | null }) => HubDocComment
  'hub.docs.resolveComment': (commentId: string, resolved: boolean) => HubDocComment
  'hub.docs.sendComment': (commentId: string, threadId: string) => HubDocComment
  'hub.docs.replyComment': (commentId: string, body: string) => HubDocComment
  'hub.docs.editComment': (commentId: string, body: string) => HubDocComment
  'hub.docs.deleteComment': (commentId: string) => void
  /** Delete a doc including versions and comments. */
  'hub.docs.delete': (docId: string) => void
  'hub.docs.move': (docId: string, projectId: string) => HubDoc

  /** Pinned items and folders of the library. */
  'hub.library.prefs': () => LibraryPrefs
  /** Pin ({ type, at }) or unpin (null). */
  'hub.library.setPin': (key: string, pin: { type: string; at: string } | null) => void
  /** Put into a folder (name) or at the top level (null). */
  'hub.library.setFolder': (key: string, folder: string | null) => void
  /** One-time takeover of the former local values; returns the number of values taken over. */
  'hub.library.importLocal': (input: { pins?: { key: string; type: string; at: string }[]; folders?: Record<string, string> }) => number

  'hub.schedules.list': (projectId?: string | null) => ScheduledTask[]
  /** This computer's tasks and projects, also asked for by the other computers */
  'hub.schedules.host': () => ScheduleHost
  /** This computer first, then the others with their tasks; unreachable ones with their last known state */
  'hub.schedules.devices': () => ScheduleDevice[]
  // deviceId: the computer the task belongs to; left out = this one
  'hub.schedules.save': (input: ScheduleInput, deviceId?: string) => ScheduledTask
  'hub.schedules.setEnabled': (id: string, enabled: boolean, deviceId?: string) => ScheduledTask
  'hub.schedules.runNow': (id: string, deviceId?: string) => ScheduledTask
  'hub.schedules.delete': (id: string, deviceId?: string) => void
  /** Save a task and give it to another computer: created there first, removed from the old one last */
  'hub.schedules.move': (input: ScheduleInput, from: string, to: string) => boolean

  'hub.connectors.list': () => ConnectorView[]
  'hub.connectors.save': (input: ConnectorInput) => ConnectorView
  /** Connect another account of the same service; starts nothing, signing in/checking follows. */
  'hub.connectors.addAccount': (input: ConnectorAccountInput) => ConnectorView
  /** "Set up with agent": starts a chat that creates what the connector needs at the provider and enters it. */
  'hub.connectors.setupWithAgent': (input: ConnectorSetupInput) => Thread
  /** Browser chosen last for setup chats, null = never chosen. */
  'hub.connectors.setupBrowser': () => BrowserEngine | null
  /** "Paste a link or configuration": recognizes servers in JSON, TOML, commands and links. Only reads, starts nothing. */
  'hub.connectors.pasteRead': (text: string) => PasteResult
  /** Stores a recognized server with the confirmed command; adding the same one again corrects it. Starts nothing yet. */
  'hub.connectors.pasteAdd': (input: PasteAddInput) => { connector: ConnectorView; needsSignIn: boolean }
  /** Pinned connectors with a newer state (asked at most every few hours). */
  'hub.connectors.updates': () => ConnectorUpdate[]
  /** Pin to the newer state; `command` as confirmed by the user. */
  'hub.connectors.applyUpdate': (id: string, command: string) => ConnectorView
  /** Folder or file for a recognized server; null = cancelled. */
  'hub.connectors.pickPath': (kind: 'folder' | 'file') => string | null
  'hub.connectors.setEnabled': (id: string, enabled: boolean) => ConnectorView
  /** The user's other computers with the app, also while they are off. Empty = nothing to offer. */
  'hub.connectors.otherDevices': () => PeerDevice[]
  /** Add a connector on all other computers too, at once or as soon as they are connected. force: although it does not work here. */
  'hub.connectors.share': (id: string, force?: boolean) => ConnectorShareResult[]
  /** No longer wait for computers it has not reached yet. */
  'hub.connectors.unshare': (id: string) => void
  /** Existing connectors: what is missing here and on a paired computer. Hands over nothing. */
  'hub.connectors.compare': (deviceId: string) => ConnectorComparison
  /** Bring over what was ticked, both ways. Only adds. */
  'hub.connectors.bring': (deviceId: string, chosen: ConnectorBring) => ConnectorBrought
  'hub.connectors.wanted': () => ConnectorWanted[]
  /** No longer wait for the ones from this computer. */
  'hub.connectors.unwant': (deviceId: string) => void
  /** Sign in here for another computer. single = the provider only keeps one sign-in, and this computer has it. */
  'hub.connectors.signInFor': (id: string, deviceId: string) => 'signedIn' | 'single' | 'failed'
  /** Without that sign-in: "Sign in" shows over there. */
  'hub.connectors.skipSignInFor': (id: string, deviceId: string) => void
  /** Check status or "Reconnect": initialize + tools/list. */
  'hub.connectors.check': (id: string) => ConnectorView
  /** Approve a taken-over connector (device switch): note gone, afterwards turn on/check as usual. */
  'hub.connectors.confirmHandoff': (id: string) => ConnectorView
  'hub.connectors.delete': (id: string) => void
  /** Scope: all projects or only the named ones (applies from the next run). */
  'hub.connectors.setScope': (id: string, scope: ConnectorScope, projectIds?: string[]) => ConnectorView
  /** All connectors with "applies in this project?". */
  'hub.connectors.forProject': (projectId: string) => ProjectConnector[]
  /** Turn tools off/on (list of the turned-off ones). */
  'hub.connectors.setDisabledTools': (id: string, tools: string[]) => ConnectorView
  /** Harnesses that do not get the connector. */
  'hub.connectors.setOffHarnesses': (id: string, harnesses: string[]) => ConnectorView
  'hub.skills.list': () => SkillView[]
  'hub.skills.get': (name: string) => SkillView & { body: string }
  /** Create or change SKILL.md (rename via originalName). */
  'hub.skills.save': (input: SkillInput) => SkillView
  'hub.skills.setEnabled': (name: string, enabled: boolean) => SkillView
  'hub.skills.setOffHarnesses': (name: string, harnesses: string[]) => SkillView
  /** Remove: the folder moves to <data folder>/skills-entfernt. */
  'hub.skills.delete': (name: string) => void
  /** Find skills in the folders of Claude Code, Codex, Gemini CLI and OpenCode (read-only). */
  'hub.skills.scan': () => SkillCandidate[]
  'hub.skills.import': (paths: string[]) => { imported: SkillView[]; failed: { name: string; reason: string }[] }
  'hub.skills.forPick': (pick: ConnectorPick) => SkillPickItem[]
  'hub.plugins.list': () => PluginView[]
  'hub.plugins.setEnabled': (id: string, enabled: boolean) => PluginView
  'hub.plugins.setOffHarnesses': (id: string, harnesses: string[]) => PluginView
  /** Remove: the folder moves to <data folder>/plugins-entfernt. */
  'hub.plugins.uninstall': (id: string) => void
  /** confirmedCommand: for entries that run a command, exactly the command shown and confirmed. */
  'hub.plugins.install': (marketplace: string, name: string, confirmedCommand?: string) => PluginView
  /** Plugins installed in Claude Code (read-only). */
  'hub.plugins.scanClaude': () => PluginCandidate[]
  'hub.plugins.importClaude': (ids: string[]) => { imported: PluginView[]; failed: { name: string; reason: string }[] }
  'hub.plugins.forPick': (pick: ConnectorPick) => PluginPickItem[]
  'hub.plugins.setForPick': (pick: ConnectorPick, id: string, on: boolean) => PluginPickItem[]
  'hub.marketplaces.list': () => MarketplaceView[]
  /** "owner/repo" or https address; fetches the repo (public, without sign-in). */
  'hub.marketplaces.add': (input: string) => MarketplaceView
  'hub.sources.preview': (input: string) => SourcePreview
  'hub.sources.add': (token: string) => MarketplaceView
  'hub.sources.discard': (token: string) => void
  'hub.sources.skills': () => SourceSkill[]
  'hub.sources.installSkill': (source: string, name: string) => SkillView
  'hub.sources.connectors': () => SourceConnector[]
  'hub.sources.installConnector': (source: string, name: string) => { connector: ConnectorView; missing: string[] }
  'hub.marketplaces.update': (name: string) => MarketplaceView
  'hub.marketplaces.remove': (name: string) => void
  /** Fetches the source and shows what would change in the catalog (nothing is taken over). */
  'hub.marketplaces.check': (name: string) => MarketplaceCheck
  /** What disappears on removal: entries in the catalog and installed plugins (they stay, but get no more updates). */
  'hub.marketplaces.removalInfo': (name: string) => { entries: number; installed: string[] }
  /** Bring an installed plugin to the catalog's state (only on click). */
  'hub.plugins.update': (id: string, confirmedCommand?: string) => PluginView
  'hub.marketplaces.catalog': (name: string) => MarketplaceEntry[]
  'hub.marketplaces.scanClaude': () => MarketplaceCandidate[]
  'hub.marketplaces.importClaude': (names: string[]) => { imported: MarketplaceView[]; failed: { name: string; reason: string }[] }
  'hub.skills.setForPick': (pick: ConnectorPick, name: string, on: boolean) => SkillPickItem[]
  /** Connectors for the plus menu (thread, new chat or coordinator). */
  'hub.connectors.forPick': (pick: ConnectorPick) => ThreadConnector[]
  /** Connector on/off there (applies from the next message). */
  'hub.connectors.setForPick': (pick: ConnectorPick, id: string, on: boolean) => ThreadConnector[]
  /** Turn on or off in a project. */
  'hub.connectors.setForProject': (id: string, projectId: string, on: boolean) => ConnectorView
  /** Read MCP servers from the configurations of Claude Code, Codex, Gemini CLI and OpenCode (read-only, values masked). */
  'hub.connectors.importScan': () => ConnectorImportCandidate[]
  /** Take over the selected candidates (rereads the sources; values only go into the encrypted storage). */
  'hub.connectors.importApply': (ids: string[]) => ConnectorImportResult
  /** Start OAuth sign-in in the browser and wait for the redirect (up to 5 min). */
  'hub.connectors.oauthSignIn': (id: string) => ConnectorView
  /** Address of the client ID metadata document (published identity, for all connectors); '' = none. */
  'hub.connectors.clientMetadataUrl': () => string
  'hub.connectors.setClientMetadataUrl': (url: string) => string
  /** Search the official MCP registry (empty = suggestions). */
  'hub.catalog.search': (query: string, cursor?: string | null) => CatalogPage
  /** Create a connector from a catalog entry; starts nothing. needsSignIn: server requires OAuth. */
  'hub.catalog.install': (input: CatalogInstallInput) => { connector: ConnectorView; needsSignIn: boolean }
  /** Delete OAuth token and registered client data. */
  'hub.connectors.oauthSignOut': (id: string) => ConnectorView
}
