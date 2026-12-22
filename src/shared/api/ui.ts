// IPC channels for UI functions: appearance, account, file picker, Finder, recently used repos, deleting projects.
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { Project } from '../types'
import type { Locale } from '../i18n'

export type ThemeSource = 'system' | 'light' | 'dark'

export interface AccountInfo {
  /** Short name of the macOS account, e.g. "marcel". */
  userName: string
  /** Full name from the macOS account, null = not readable. */
  fullName: string | null
}

export interface RecentRepo {
  path: string
  name: string
  /** Last change to the Git state (ISO). */
  updatedAt: string
}

export interface AttachmentImport {
  /** Original path (or name for data without a path). */
  source: string
  /** Path of the copy, if it worked. */
  path?: string
  name: string
  size?: number
  error?: string
}

export interface AttachmentInfo {
  path: string
  exists: boolean
  size: number | null
  type: 'image' | 'pdf' | 'text' | 'file'
  pages: number | null
}

export type AttachmentPreview = { type: 'image'; dataUrl: string } | { type: 'text'; text: string; truncated: boolean } | { type: 'pdf'; url: string }

export interface UiApi {
  /** Sets nativeTheme.themeSource so that prefers-color-scheme and native elements follow. */
  'ui.setThemeSource': (source: ThemeSource) => void
  /** Language of the app (Settings → General); the main process stores it for menus, notifications and agents. */
  'ui.setLocale': (locale: Locale) => Locale
  'ui.account': () => AccountInfo
  /** File picker for attachments in the composer. Empty list = cancelled. */
  'ui.pickFiles': (kind: 'files' | 'images') => string[]
  /**
   * Copies files into Leitstand's attachment folder so they do not disappear when the original is deleted.
   * No size limit; missing or unreadable files (or a full disk) come back with error.
   */
  /** projectId: storage per project (moves along on device switch); without = shared folder. */
  'attachments.import': (paths: string[], projectId?: string | null) => AttachmentImport[]
  /**
   * Store pasted or dragged data without a path (e.g. a screenshot from the clipboard) in chunks:
   * dataStart → dataAppend (each at most ATTACHMENT_DATA_CHUNK bytes, in order) → dataFinish; on errors dataAbort.
   */
  'attachments.dataStart': (name: string, projectId?: string | null) => { id: string } | { error: string }
  'attachments.dataAppend': (id: string, chunk: Uint8Array) => boolean
  'attachments.dataFinish': (id: string) => AttachmentImport
  'attachments.dataAbort': (id: string) => void
  /** Size, type, page count (PDF) and whether the file is still there. */
  'attachments.info': (paths: string[]) => AttachmentInfo[]
  /** Preview: image as data URL, text as an excerpt; otherwise null (then open it). */
  'attachments.preview': (path: string) => AttachmentPreview | null
  /** Opens the file with the default program – only document and image types, never programs or scripts. */
  'attachments.open': (path: string) => boolean
  /** Shows an attached file in the Finder (files only; opens nothing). */
  'attachments.reveal': (path: string) => boolean
  /** Shows a file or folder in the Finder. false = does not exist. */
  'ui.revealPath': (path: string) => boolean
  /** Closes the window (⌘W when no content tab is open). */
  'ui.closeWindow': () => void
  /** Opens a folder in the Finder (folders only, no files). */
  'ui.openFolder': (path: string) => boolean
  /** Git repos in common development folders, newest first, without existing projects. */
  'ui.recentRepos': () => RecentRepo[]
  /** Archived projects (projects.list returns only active ones). */
  'projects.listArchived': () => Project[]
  /** Deletes a project including threads, chat and memory from Leitstand. The folder on disk stays. */
  'projects.delete': (projectId: string) => void
}
