// Fertig-/Fehler-Hinweise eines Threads (Projekt-Chat, System-Mitteilung): ruhige Sätze ohne Fettdruck mitten im Satz.
// Der Thread-Titel kommt oft aus einem Modell und kann Markdown enthalten („**Startseite** überarbeiten“) – hier wird
// er zu reinem Text und steht in Anführungszeichen.

/** Markdown aus einer Zeile entfernen (Fett, kursiv, Code, Links, Überschrift-/Zitat-Zeichen), Leerraum zusammenziehen */
export function plainInline(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/(\*\*|__|~~)(.+?)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}*])[*_]([^*_\n]+?)[*_](?=[^\p{L}\p{N}*]|$)/gu, '$1$2')
    // übrig gebliebene, nicht geschlossene Marker
    .replace(/\*{1,3}|~~/g, '')
    .replace(/^\s*(#{1,6}|>)\s+/, '')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Thread-Titel als reiner Text (leer → „Thread“); Anführungszeichen am Rand fallen weg, weil der Satz eigene setzt */
export function plainTitle(title: string): string {
  const t = plainInline(title).replace(/^[„"“'‚‘»«]+|[“"”'‘’«»]+$/g, '').trim()
  return t || 'Thread'
}

/** Titel nur für die Anzeige säubern (alte Titel mit **Markdown** bleiben gespeichert, wie sie sind) */
export function displayTitle(title: string): string {
  return plainInline(title).trim() || title
}

/** Kopfzeile der Fertig-Meldung: „Startseite überarbeiten“ ist fertig. */
export function finishedHead(title: string): string {
  return `„${plainTitle(title)}“ ist fertig.`
}

/** Kopf der Fehler-Meldung (der Grund folgt nach dem Doppelpunkt) */
export function failedHead(title: string): string {
  return `„${plainTitle(title)}“ ist fehlgeschlagen:`
}

// Alte Meldungen (vor dieser Änderung gespeichert): **Titel** ist fertig. / **Titel** ist fehlgeschlagen:
const LEGACY_HEAD = /^\*\*(.+?)\*\* ist (fertig\.|fehlgeschlagen:)/
const HEAD = /^(?:\*\*.+?\*\*|„[^\n]*?“) ist fertig\.\s*/

/** Text einer Fertig-Meldung ohne die Kopfzeile (alte und neue Form) */
export function stripFinishedHead(content: string): string {
  return content.replace(HEAD, '').trim()
}

/** Gespeicherte Meldung in die ruhige Form bringen (alte Meldungen mit Fettdruck im Satz) */
export function calmNotice(content: string): string {
  const m = LEGACY_HEAD.exec(content)
  if (!m) return content
  const head = m[2] === 'fertig.' ? finishedHead(m[1]) : failedHead(m[1])
  return head + content.slice(m[0].length)
}
