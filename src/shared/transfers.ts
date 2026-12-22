// Anzeige von Anhang-Übertragungen (src/main/sync/files.ts): Zustand in Worten, Prozent, Größen, verständliche Gründe und
// welche Zeilen/Platzhalter an einer Nachricht stehen. Reine Logik, getestet in tests/transfers-view.test.ts.
import type { MessageAttachment } from './attachments'
import type { SyncTransfer } from './api/sync'
import { cleanFileRefs, localFiles, safeFileName } from './synced-files'
import { localeTag, t as tr } from './i18n'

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
  const num = i === 0 ? String(Math.round(v)) : v.toLocaleString(localeTag(), { maximumFractionDigits: v < 10 ? 1 : 0 })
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
  if (!e) return tr('Unknown error')
  // gehostet nennt der Server die Stufe („Free erlaubt …“) – dort hilft das Abo; ein eigener Server hat kein Abo, nur ein Kontingent
  if (/erlaubt .*speicher|allows .*storage|upgrade/i.test(e) && !/je datei|dateien bis|per file|files up to/i.test(e)) return tr('No longer fits into the storage of your plan – more space under Settings → Plan.')
  if (/kontingent|speicher.*erschöpft|quota|storage.*exhausted/i.test(e)) return tr('The storage on the server is full – whoever runs the server can raise the quota.')
  if (/nicht erreichbar|not reachable|fetch failed|network|ECONN|ETIMEDOUT|ENOTFOUND|timeout/i.test(e)) return tr('No connection to the server.')
  if (/prüfsumme|entschlüsseln|falsche länge|passt nicht zum verweis|checksum|decrypt|wrong length|does not match the reference/i.test(e)) return tr('The file arrived damaged or changed and was not taken over.')
  if (/fehlt oder hat sich geändert|während des hochladens geändert|missing or has changed|changed while uploading/i.test(e)) return tr('The file was moved, deleted or changed on this device.')
  // Grenze der Stufe beim gehosteten Dienst („Free erlaubt Dateien bis 100 MB – Upgrade unter Abo“)
  const tier = /(?:erlaubt Dateien bis|allows files up to) ([\d.,]+ ?[KMGT]?B)/i.exec(e)
  if (tier) return tr('The file is larger than your plan allows (up to {size} per file). Larger files are available under Settings → Plan.', { size: tier[1] })
  if (/zu groß|too large/i.test(e)) {
    // eigener Server mit gesetzter Grenze („höchstens 500 MB“) bzw. mehr Teile, als ein Server annimmt („über 40 GB“)
    const n = /(höchstens|über|at most|over) ([\d.,]+ ?[KMGT]?B)/i.exec(e)
    if (!n) return tr('The file is too large to sync.')
    const atMost = /^(höchstens|at most)$/i.test(n[1])
    return atMost ? tr('The file is too large to sync (at most {size}).', { size: n[2] }) : tr('The file is too large to sync (over {size}).', { size: n[2] })
  }
  if (/nicht angemeldet|not signed in|auth|401/i.test(e)) return tr('The sign-in to the server has expired – please sign in again under Settings → Storage & key.')
  if (/not.?found|404|gibt es nicht|does not exist/i.test(e)) return tr('The file is no longer on the server.')
  return e.length > 160 ? `${e.slice(0, 157)}…` : e
}

/** Zustand einer Übertragung in Worten, mit Ton, Balken und erlaubten Knöpfen */
export function transferStatus(t: SyncTransfer): TransferStatus {
  const amount = tr('{done} of {total}', { done: bytesText(Math.min(t.done, t.size)), total: bytesText(t.size) })
  switch (t.state) {
    case 'pending':
      return { label: tr('Waiting'), detail: t.done > 0 ? tr('{amount} – continues at the next sync', { amount }) : tr('Starts at the next sync'), tone: 'muted', percent: t.done > 0 ? transferPercent(t) : null, canCancel: true, canRetry: false }
    case 'running': {
      const pct = transferPercent(t)
      // alle Teile übertragen: Prüfsumme wird noch gerechnet bzw. der Server schließt ab
      if (pct >= 100) return { label: tr('Verifying'), detail: amount, tone: 'active', percent: 100, canCancel: true, canRetry: false }
      return { label: t.direction === 'up' ? tr('Uploading · {percent}%', { percent: pct }) : tr('Downloading · {percent}%', { percent: pct }), detail: amount, tone: 'active', percent: pct, canCancel: true, canRetry: false }
    }
    case 'done':
      return { label: t.direction === 'up' ? tr('Uploaded') : tr('Downloaded', undefined, 'transfer'), detail: bytesText(t.size), tone: 'ok', percent: null, canCancel: false, canRetry: false }
    case 'cancelled':
      return { label: tr('Cancelled'), detail: tr('Nothing is transferred until you try again'), tone: 'muted', percent: null, canCancel: false, canRetry: true }
    case 'failed':
      return { label: tr('Failed'), detail: transferReason(t.error), tone: 'danger', percent: null, canCancel: false, canRetry: true }
    case 'skipped':
      return { label: tr('Stays on this device'), detail: transferReason(t.error ?? 'too large'), tone: 'muted', percent: null, canCancel: false, canRetry: false }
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
 * Zeile – laufende/fehlgeschlagene Übertragungen (bei Bildern mit Vorschau nur fehlgeschlagene/abgebrochene) sowie Platzhalter für angekündigte, noch nicht geholte Dateien.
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
  // Ein Bild ist schon als Vorschau zu sehen: eine Zeile braucht es nur, wenn etwas nicht geklappt hat (oder abgebrochen ist)
  const previews = new Set(attachments.flatMap((a) => (a.kind === 'image' ? [safeFileName(a.path)] : [])))
  const quiet = (t: SyncTransfer) => (t.state === 'done' || t.state === 'running' || t.state === 'pending') && previews.has(t.name)
  for (const t of ups) if (recent(t) && !quiet(t)) items.push({ id: t.id, name: t.name, size: t.size, transfer: t })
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
