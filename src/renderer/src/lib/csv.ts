// CSV einlesen für die Tabellen-Vorschau: Anführungszeichen ("" als Escape, Zeilenumbrüche im Feld),
// Trennzeichen aus Komma, Semikolon und Tab erkannt, BOM entfernt, höchstens maxRows Zeilen.

export type CsvDelimiter = ',' | ';' | '\t'

export interface ParsedCsv {
  rows: string[][]
  delimiter: CsvDelimiter
  /** Mehr Zeilen in der Datei als zurückgegeben. */
  truncated: boolean
}

const CANDIDATES: CsvDelimiter[] = [';', ',', '\t']

/** Trennzeichen aus den ersten Zeilen: das, das außerhalb von Anführungszeichen am häufigsten und am gleichmäßigsten vorkommt. */
export function detectDelimiter(text: string): CsvDelimiter {
  const counts = new Map<CsvDelimiter, number[]>(CANDIDATES.map((d) => [d, [0]]))
  let quoted = false
  let lines = 0
  for (let i = 0; i < text.length && lines < 10; i++) {
    const ch = text[i]
    if (ch === '"') {
      if (quoted && text[i + 1] === '"') i++
      else quoted = !quoted
    } else if (!quoted && (ch === '\n' || ch === '\r')) {
      if (ch === '\r' && text[i + 1] === '\n') i++
      lines++
      for (const c of counts.values()) c.push(0)
    } else if (!quoted && (ch === ',' || ch === ';' || ch === '\t')) {
      const c = counts.get(ch)!
      c[c.length - 1]++
    }
  }
  let best: CsvDelimiter = ','
  let bestScore = 0
  for (const d of CANDIDATES) {
    const per = counts.get(d)!.filter((n, i, all) => n > 0 || i < all.length - 1) // leere letzte Zeile ignorieren
    const first = per[0] ?? 0
    if (!first) continue
    // gleich viele Felder in allen Zeilen zählt mehr als ein einzelner Ausreißer
    const steady = per.filter((n) => n === first).length / per.length
    const score = first * (0.5 + steady)
    if (score > bestScore) {
      best = d
      bestScore = score
    }
  }
  return best
}

export function parseCsv(input: string, maxRows = 2000, delimiter?: CsvDelimiter): ParsedCsv {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input
  const d = delimiter ?? detectDelimiter(text)
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let i = 0
  const endRow = (): boolean => {
    row.push(field)
    field = ''
    rows.push(row)
    row = []
    return rows.length >= maxRows
  }
  for (; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else quoted = false
      } else field += ch
    } else if (ch === '"' && field === '') quoted = true
    else if (ch === d) {
      row.push(field)
      field = ''
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      if (endRow()) {
        i++
        break
      }
    } else field += ch
  }
  const rest = text.slice(i)
  if (rows.length >= maxRows) return { rows, delimiter: d, truncated: rest.trim() !== '' }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return { rows, delimiter: d, truncated: false }
}
