// Anhänge an Nachrichten. Transport an die Harness bleibt Text (Pfade bzw. Kontext-Inhalt am Ende der Nachricht),
// damit jede Harness sie liest; die Oberfläche trennt den Block wieder ab und zeigt Kacheln statt Rohtext.
// Das Format gilt auch für ältere Nachrichten, die schon so gespeichert sind.

import { splitTags } from './tags'

export const ATTACHMENTS_HEADER = 'Anhänge (lokale Pfade):'
const IMAGE_MARK = ' (Bild)'
const CONTEXT_RE = /\n\n---\nKontext aus „([^“\n]*)“:\n\n/
// Anhänge haben keine feste Größengrenze: Kopieren, Abgleich und Übergabe an die Harness laufen über Pfade bzw. in
// Teilen (src/main/ipc/attachments.ts, src/main/sync/files.ts). Grenzen setzt nur der gehostete Dienst je Stufe.
/** Stückgröße, in der Daten ohne Pfad (Einfügen, Ziehen aus dem Browser) in den Hauptprozess gehen */
export const ATTACHMENT_DATA_CHUNK = 4 * 1024 * 1024
/** Kontext-Dokumente werden so weit gekürzt mitgeschickt. */
export const CONTEXT_LIMIT = 12_000

export interface FileAttachment {
  kind: 'file' | 'image'
  path: string
  /** Anzeigename; ohne Angabe der Dateiname aus dem Pfad. */
  name?: string
}

export interface ContextAttachment {
  kind: 'doc'
  label: string
  content: string
}

export type MessageAttachment = FileAttachment | ContextAttachment

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|heic|svg|bmp|tiff?)$/i
export const isImagePath = (p: string): boolean => IMAGE_EXT.test(p)
export const fileName = (p: string): string => p.split('/').pop() || p

/** Hängt Anhänge als Text an: Pfade für Dateien und Bilder (die Harness liest sie selbst), Inhalt für Kontext-Docs. */
export function joinAttachments(text: string, list: MessageAttachment[]): string {
  const files = list.filter((a): a is FileAttachment => a.kind !== 'doc')
  const docs = list.filter((a): a is ContextAttachment => a.kind === 'doc')
  let out = text
  if (files.length) out += `\n\n${ATTACHMENTS_HEADER}\n` + files.map((a) => `- ${a.path}${a.kind === 'image' ? IMAGE_MARK : ''}`).join('\n')
  for (const d of docs) {
    const body = d.content.length > CONTEXT_LIMIT ? d.content.slice(0, CONTEXT_LIMIT) + '\n…(gekürzt)' : d.content
    out += `\n\n---\nKontext aus „${d.label}“:\n\n${body}`
  }
  return out
}

/**
 * Trennt sichtbaren Text und Anhänge. Erkennt nur den Block am Ende, wie joinAttachments ihn schreibt;
 * steht die Überschrift mitten im Text, bleibt alles Text.
 */
export function splitAttachments(content: string): { text: string; attachments: MessageAttachment[] } {
  let rest = content
  const docs: ContextAttachment[] = []
  // Kontext-Blöcke stehen hinter dem Datei-Block; von vorn nach hinten abtrennen
  const firstCtx = rest.search(CONTEXT_RE)
  if (firstCtx >= 0) {
    const tail = rest.slice(firstCtx)
    rest = rest.slice(0, firstCtx)
    const parts = tail.split(CONTEXT_RE) // ['', label1, body1, label2, body2, …]
    for (let i = 1; i < parts.length; i += 2) docs.push({ kind: 'doc', label: parts[i], content: parts[i + 1] ?? '' })
  }
  const files: FileAttachment[] = []
  const at = rest.lastIndexOf(`\n\n${ATTACHMENTS_HEADER}\n`)
  const atStart = rest.startsWith(`${ATTACHMENTS_HEADER}\n`)
  if (at >= 0 || atStart) {
    const block = rest.slice(atStart && at < 0 ? ATTACHMENTS_HEADER.length + 1 : at + ATTACHMENTS_HEADER.length + 3)
    const lines = block.split('\n')
    if (lines.length && lines.every((l) => l.startsWith('- /') || l.trim() === '')) {
      for (const l of lines) {
        if (!l.trim()) continue
        let p = l.slice(2)
        const image = p.endsWith(IMAGE_MARK)
        if (image) p = p.slice(0, -IMAGE_MARK.length)
        files.push({ kind: image || isImagePath(p) ? 'image' : 'file', path: p })
      }
      rest = atStart && at < 0 ? '' : rest.slice(0, at)
    }
  }
  // Platzhalter „Siehe Anhänge.“ (nur Anhänge gesendet) verschwinden lassen – auch hinter Auftragsblöcken (Pillen)
  const visible = splitTags(rest).text
  const text = visible.trim() === 'Siehe Anhänge.' && (files.length || docs.length) ? rest.slice(0, rest.length - visible.length) : rest
  return { text, attachments: [...files, ...docs] }
}

/** Bilder unter den Anhängen eines Auftrags (für Harnesses, die Bilder nativ annehmen). */
export function imagePathsOf(prompt: string): string[] {
  return splitAttachments(prompt)
    .attachments.filter((a): a is FileAttachment => a.kind === 'image')
    .map((a) => a.path)
}

/** Text ohne den Block mit lokalen Datei-Pfaden (Anhänge bleiben auf dem Rechner); Kontext-Texte bleiben drin */
export function withoutLocalPaths(content: string): string {
  const { text, attachments } = splitAttachments(content)
  if (!attachments.some((a) => a.kind !== 'doc')) return content
  return joinAttachments(text, attachments.filter((a): a is ContextAttachment => a.kind === 'doc'))
}

/** Zeichen, an denen ein Pfad im Fließtext endet (Leerraum, Anführungszeichen, Klammern, Satzzeichen-Trenner) */
const PATH_END = `\\s"'\`<>()\\[\\]{}|,;“”„`
/** Wurzeln lokaler Pfade (nur diese werden gekürzt – „/api/v1/users“, Regex-Literale oder Routen bleiben stehen) */
const UNIX_ROOTS = '~|\\/(?:Users|home|Volumes|private|var\\/folders|tmp|root|mnt|media|srv|opt)'
const WIN_ROOTS = 'Users|Documents and Settings|ProgramData|Program Files'

const LOCAL_PATH_RES: RegExp[] = [
  // file://-Adressen (auch file:///C:/…)
  new RegExp(`file:\\/\\/[^${PATH_END}]*\\/([^${PATH_END}/]+)`, 'gi'),
  // Windows: C:\x\datei.txt (auch doppelte Backslashes wie in JSON), C:/Users/x/datei.txt, \\server\freigabe\datei
  new RegExp(`(?:\\b[A-Za-z]:\\\\{1,2}|\\b[A-Za-z]:\\/(?=${WIN_ROOTS})|\\\\{2,4}[^${PATH_END}\\\\/]+\\\\{1,2})(?:[^${PATH_END}\\\\/]+(?:\\\\{1,2}|\\/))*([^${PATH_END}\\\\/]+)`, 'g'),
  // Unix: ~/… oder unter einer bekannten Wurzel; nicht mitten in einem Wort, einer URL („//“) oder nach „.“
  new RegExp(`(?<![A-Za-z0-9.~/-])(?:${UNIX_ROOTS})(?:\\/[^${PATH_END}/]+)*\\/([^${PATH_END}/]+)`, 'g')
]

/** Lokale Pfade im Text auf den Dateinamen kürzen (der Ort fällt weg); bis zum Fixpunkt, damit idempotent */
export function neutralizePaths(text: string): string {
  let out = text
  let prev: string
  do {
    prev = out
    for (const re of LOCAL_PATH_RES) out = out.replace(re, (_m, name: string) => name)
  } while (out !== prev)
  return out
}

/**
 * Fassung einer Nachricht für geteilte Bereiche (andere Personen): ohne Anhangs-Block mit lokalen Pfaden, Werkzeug-Zeilen
 * ohne Befehlszeilen, und überall lokale Pfade (Unix, Windows, file://) auf den Dateinamen gekürzt. Idempotent – die
 * Autorensignatur läuft über genau diese Fassung. Nicht erfasst: Pfade mit Leerzeichen (nur der Teil nach dem letzten
 * Leerzeichen bleibt als Name stehen, der Ort davor kann stehen bleiben).
 */
export function sharedContent(kind: string, content: string): string {
  if (kind === 'tool_use' && content.startsWith('$')) return 'Befehl ausgeführt'
  return neutralizePaths(kind === 'tool_use' ? content : withoutLocalPaths(content))
}
