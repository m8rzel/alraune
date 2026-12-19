// Anzeige von Anhang-Übertragungen (src/main/sync/files.ts): Zustand in Worten, Prozent, Größen, verständliche Gründe und
// welche Zeilen/Platzhalter an einer Nachricht stehen. Reine Logik, getestet in tests/transfers-view.test.ts.
import type { MessageAttachment } from './attachments'
import type { SyncTransfer } from './api/sync'
import { cleanFileRefs, localFiles } from './synced-files'

export type TransferTone = 'muted' | 'active' | 'ok' | 'danger'

export interface TransferStatus {
  /** Kurzer Zustand für die Zeile („Lädt hoch · 42 %“) */
  label: string
  /** Erklärung darunter (Grund bei Fehlern), sonst null */
  detail: string | null
  tone: TransferTone
  /** null = kein Balken (wartet ohne Fortschritt, fertig, Fehler) */
  percent: number | null
  canCancel: boolean
  canRetry: boolean
}

/** Größe in Byte für Menschen: 1000er-Stufen wie auf der Abo-Seite, deutsches Komma */
export function bytesText(n: number): string {
  const units = ['Byte', 'KB', 'MB', 'GB', 'TB']
  let v = Math.max(0, n)
  let i = 0
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i++
  }
  const num = i === 0 ? String(Math.round(v)) : v.toLocaleString('de-DE', { maximumFractionDigits: v < 10 ? 1 : 0 })
  return `${num} ${units[i]}`
}

/** Fortschritt in ganzen Prozent (0–100); leere Datei zählt als fertig, sobald sie fertig ist */
export function transferPercent(t: Pick<SyncTransfer, 'done' | 'size' | 'state'>): number {
  if (t.state === 'done') return 100
  if (t.size <= 0) return 0
  return Math.max(0, Math.min(100, Math.floor((t.done / t.size) * 100)))
}

/** Fehlertext aus Hauptprozess oder Server in einen Satz für Nicht-Techniker übersetzen */
export function transferReason(error: string | null | undefined): string {
  const e = (error ?? '').trim()
  if (!e) return 'Unbekannter Fehler'
  // gehostet nennt der Server die Stufe („Free erlaubt …“) – dort hilft das Abo; ein eigener Server hat kein Abo, nur ein Kontingent
  if (/erlaubt .*speicher|upgrade/i.test(e) && !/je datei|dateien bis/i.test(e)) return 'Passt nicht mehr in den Speicher deiner Stufe – mehr Platz unter Einstellungen → Abo.'
  if (/kontingent|speicher.*erschöpft/i.test(e)) return 'Der Speicher beim Server ist voll – wer den Server betreibt, kann das Kontingent erhöhen.'
  if (/nicht erreichbar|fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|timeout/i.test(e)) return 'Keine Verbindung zum Server.'
  if (/prüfsumme|entschlüsseln|falsche länge|passt nicht zum verweis/i.test(e)) return 'Die Datei kam beschädigt oder verändert an und wurde nicht übernommen.'
  if (/fehlt oder hat sich geändert|während des hochladens geändert/i.test(e)) return 'Die Datei wurde auf diesem Gerät verschoben, gelöscht oder verändert.'
  // Grenze der Stufe beim gehosteten Dienst („Free erlaubt Dateien bis 100 MB – Upgrade unter Abo“)
  const tier = /erlaubt Dateien bis ([\d.,]+ ?[KMGT]?B)/i.exec(e)
  if (tier) return `Die Datei ist größer, als das Abo erlaubt (bis ${tier[1]} je Datei). Größere Dateien gibt es unter Einstellungen → Abo.`
  if (/zu groß/i.test(e)) {
    // eigener Server mit gesetzter Grenze („höchstens 500 MB“) bzw. mehr Teile, als ein Server annimmt („über 40 GB“)
    const n = /(höchstens|über) ([\d.,]+ ?[KMGT]?B)/i.exec(e)
    return n ? `Die Datei ist zu groß für den Abgleich (${n[1].toLowerCase()} ${n[2]}).` : 'Die Datei ist zu groß für den Abgleich.'
  }
  if (/nicht angemeldet|auth|401/i.test(e)) return 'Die Anmeldung beim Server ist abgelaufen – bitte unter Einstellungen → Speicherort & Schlüssel neu anmelden.'
  if (/not.?found|404|gibt es nicht/i.test(e)) return 'Die Datei liegt nicht mehr beim Server.'
  return e.length > 160 ? `${e.slice(0, 157)}…` : e
}

/** Zustand einer Übertragung in Worten, mit Ton, Balken und erlaubten Knöpfen */
export function transferStatus(t: SyncTransfer): TransferStatus {
  const amount = `${bytesText(Math.min(t.done, t.size))} von ${bytesText(t.size)}`
  switch (t.state) {
    case 'pending':
      return { label: 'Wartet', detail: t.done > 0 ? `${amount} – geht beim nächsten Abgleich weiter` : 'Startet beim nächsten Abgleich', tone: 'muted', percent: t.done > 0 ? transferPercent(t) : null, canCancel: true, canRetry: false }
    case 'running': {
      const pct = transferPercent(t)
      // alle Teile übertragen: Prüfsumme wird noch gerechnet bzw. der Server schließt ab
      if (pct >= 100) return { label: 'Wird geprüft', detail: amount, tone: 'active', percent: 100, canCancel: true, canRetry: false }
      return { label: `${t.direction === 'up' ? 'Lädt hoch' : 'Lädt herunter'} · ${pct} %`, detail: amount, tone: 'active', percent: pct, canCancel: true, canRetry: false }
    }
    case 'done':
      return { label: t.direction === 'up' ? 'Hochgeladen' : 'Geholt', detail: bytesText(t.size), tone: 'ok', percent: null, canCancel: false, canRetry: false }
    case 'cancelled':
      return { label: 'Abgebrochen', detail: 'Nichts wird übertragen, bis du es erneut versuchst', tone: 'muted', percent: null, canCancel: false, canRetry: true }
    case 'failed':
      return { label: 'Fehlgeschlagen', detail: transferReason(t.error), tone: 'danger', percent: null, canCancel: false, canRetry: true }
    case 'skipped':
      return { label: 'Bleibt auf diesem Gerät', detail: transferReason(t.error ?? 'zu groß'), tone: 'muted', percent: null, canCancel: false, canRetry: false }
  }
}

/** Läuft oder wartet noch etwas? */
export const transfersBusy = (list: readonly SyncTransfer[]): boolean => list.some((t) => t.state === 'pending' || t.state === 'running')

/** So lange steht „Hochgeladen“/„Geholt“ noch an der Nachricht */
export const DONE_VISIBLE_MS = 60_000

export interface MessageFileItem {
  /** Blob-Kennung */
  id: string
  name: string
  size: number
  /** null = Platzhalter: angekündigt, aber noch nicht in Arbeit („wird geholt“) */
  transfer: SyncTransfer | null
}

/**
 * Was an einer Nachricht zu Anhängen steht: die Kacheln (ohne Pfade des anderen Geräts) und darunter je Datei eine
 * Zeile – laufende/fehlgeschlagene Übertragungen sowie Platzhalter für angekündigte, noch nicht geholte Dateien.
 * rows: Übertragungen dieses Projekts (alle Zustände), now: für „kürzlich fertig“.
 */
export function messageFileView(
  meta: unknown,
  attachments: MessageAttachment[],
  messageId: string,
  rows: readonly SyncTransfer[],
  now: number
): { attachments: MessageAttachment[]; items: MessageFileItem[] } {
  const mine = rows.filter((r) => r.messageId === messageId)
  const refs = cleanFileRefs(meta && typeof meta === 'object' ? (meta as Record<string, unknown>).files : null)
  const local = localFiles(meta)
  const localIds = new Set(local.map((l) => l.b))
  const recent = (t: SyncTransfer) => t.state !== 'done' || now - Date.parse(t.updatedAt) < DONE_VISIBLE_MS
  const items: MessageFileItem[] = []
  // Eigene Uploads dieses Geräts
  const ups = mine.filter((r) => r.direction === 'up')
  for (const t of ups) if (recent(t)) items.push({ id: t.id, name: t.name, size: t.size, transfer: t })
  // Von anderswo: Verweise ohne eigenen Upload. Die Pfade im Text gehören dann zum anderen Gerät – nicht als Kachel zeigen.
  const upIds = new Set(ups.map((r) => r.id))
  const foreign = refs.length > 0 && !refs.some((r) => upIds.has(r.b))
  if (!foreign) return { attachments, items }
  const localPaths = new Set(local.map((l) => l.path))
  const shown = attachments.filter((a) => a.kind === 'doc' || localPaths.has(a.path))
  for (const ref of refs) {
    if (localIds.has(ref.b)) continue
    const t = mine.find((r) => r.id === ref.b && r.direction === 'down') ?? null
    if (t && !recent(t)) continue
    items.push({ id: ref.b, name: ref.n, size: ref.s, transfer: t })
  }
  return { attachments: shown, items }
}
