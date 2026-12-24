// Result files in the chat (src/main/threads/result-files.ts). Mixed into LeitstandApi (src/shared/ipc.ts).
import type { ResultFile, ResultFileKind } from '../result-files'

export interface ResultFileInfo {
  path: string
  exists: boolean
  kind: ResultFileKind
  size: number
  mtime: number
  /** Located on this SSH target (preview fetched via ssh) */
  remote?: string
  /** A copy is already here (preview and opening without waiting) */
  cached?: boolean
}

/** Result files of a chat or project, newest first; threadId for the assignment in the library */
export interface ResultFileEntry extends ResultFile {
  threadId: string | null
  root: string | null
  exists: boolean
}

export interface FilesApi {
  /** State of the files (do they still exist on this device, size) – only for allowed paths, otherwise exists: false */
  'files.info': (paths: string[], root: string | null) => ResultFileInfo[]
  /** Thumbnail (Quick Look) as a data URL or null */
  'files.thumbnail': (path: string, size?: number) => string | null
  /** Beginning of a text file */
  'files.textHead': (path: string) => string | null
  /** Fetch a file from an SSH target (large files only on click); true = a copy is now here */
  'files.fetch': (path: string) => boolean
  'files.reveal': (path: string) => boolean
  /** Open with the default app – only documents, images and media */
  'files.open': (path: string) => boolean
  /** Right-click menu for the file (copy, save, share, show); x/y = clicked spot in the window. false = not on this device */
  'files.menu': (path: string, x: number, y: number) => boolean
  /** Choose a folder and copy the files into it; number of copied files (0 = cancelled) */
  'files.saveTo': (paths: string[]) => number
  /** Copy into the project folder (subfolder `Ergebnisse`) */
  'files.copyToProject': (paths: string[], projectId: string) => number
  /** All result files of a chat */
  'files.ofThread': (threadId: string) => ResultFileEntry[]
  /** All result files of a project (library "Files") */
  'files.ofProject': (projectId: string) => ResultFileEntry[]
  /** Older answers without tiles: existing files mentioned in the text (only read, nothing stored) */
  'files.inText': (threadId: string) => { messageId: string; files: ResultFile[] }[]
}
