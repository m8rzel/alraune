// Ergebnis-Dateien im Chat (src/main/threads/result-files.ts). Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.
import type { ResultFile, ResultFileKind } from '../result-files'

export interface ResultFileInfo {
  path: string
  exists: boolean
  kind: ResultFileKind
  size: number
  mtime: number
  /** Liegt auf diesem SSH-Ziel (Vorschau über ssh geholt) */
  remote?: string
  /** Kopie liegt schon hier (Vorschau und Öffnen ohne Warten) */
  cached?: boolean
}

/** Ergebnis-Dateien eines Chats oder Projekts, neueste zuerst; threadId für die Zuordnung in der Bibliothek */
export interface ResultFileEntry extends ResultFile {
  threadId: string | null
  root: string | null
  exists: boolean
}

export interface FilesApi {
  /** Stand der Dateien (gibt es sie auf diesem Gerät noch, Größe) – nur für erlaubte Pfade, sonst exists: false */
  'files.info': (paths: string[], root: string | null) => ResultFileInfo[]
  /** Vorschaubild (Quick Look) als data-URL oder null */
  'files.thumbnail': (path: string, size?: number) => string | null
  /** Anfang einer Textdatei */
  'files.textHead': (path: string) => string | null
  /** Datei von einem SSH-Ziel holen (große Dateien erst auf Klick); true = Kopie liegt jetzt hier */
  'files.fetch': (path: string) => boolean
  'files.reveal': (path: string) => boolean
  /** Mit der Standard-App öffnen – nur Dokumente, Bilder und Medien */
  'files.open': (path: string) => boolean
  /** Ordner wählen und die Dateien hineinkopieren; Zahl der kopierten (0 = abgebrochen) */
  'files.saveTo': (paths: string[]) => number
  /** In den Projektordner kopieren (Unterordner „Ergebnisse“) */
  'files.copyToProject': (paths: string[], projectId: string) => number
  /** Alle Ergebnis-Dateien eines Chats */
  'files.ofThread': (threadId: string) => ResultFileEntry[]
  /** Alle Ergebnis-Dateien eines Projekts (Bibliothek „Dateien“) */
  'files.ofProject': (projectId: string) => ResultFileEntry[]
  /** Ältere Antworten ohne Kacheln: vorhandene Dateien, die im Text genannt sind (nur gelesen, nichts gespeichert) */
  'files.inText': (threadId: string) => { messageId: string; files: ResultFile[] }[]
}
