// Wer hat eine Nachricht in einem geteilten Projekt geschrieben? Reine Logik für die Anzeige (ohne React).
import type { AuthorVerdict } from '@shared/api/sync'
import { t } from '@shared/i18n'
import { translatedLabels } from './format'

export interface AuthorView {
  /** Anzeigename: Teil der E-Mail vor dem @ (ohne E-Mail: „Andere Person“) */
  name: string
  email: string | null
  initials: string
  /** Index in AUTHOR_PALETTE, stabil je E-Mail (bzw. Konto) */
  tone: number
  verdict: AuthorVerdict
  /** Die Nachricht nennt eine andere Adresse als die Mitgliederliste – oder gibt sich als eigene aus, ohne es zu sein */
  mismatch: 'email' | 'self' | null
}

/** Hintergrund hell/dunkel und Schrift je Ton (light-dark wie in lib/format.ts) */
export const AUTHOR_PALETTE: { bg: string; fg: string }[] = [
  { bg: 'light-dark(#F8E1DC, rgba(214,104,90,0.22))', fg: 'light-dark(#9A3B2E, #F0A396)' },
  { bg: 'light-dark(#E5ECFB, rgba(138,168,240,0.20))', fg: 'light-dark(#3559B8, #A9BFF4)' },
  { bg: 'light-dark(#E3F1EA, rgba(124,195,154,0.20))', fg: 'light-dark(#2E6B4C, #95D4B0)' },
  { bg: 'light-dark(#ECE8FB, rgba(167,150,240,0.20))', fg: 'light-dark(#5B46C2, #BBAFF3)' },
  { bg: 'light-dark(#FBEBDA, rgba(230,162,106,0.20))', fg: 'light-dark(#97521A, #EDB585)' },
  { bg: 'light-dark(#F7E2EF, rgba(214,120,180,0.20))', fg: 'light-dark(#97306F, #E9A6CF)' },
  { bg: 'light-dark(#DFF0F2, rgba(110,190,200,0.20))', fg: 'light-dark(#22666F, #8FD0D8)' },
  { bg: 'light-dark(#EEEDE6, rgba(255,255,255,0.12))', fg: 'light-dark(#4A4945, #D8D6CF)' }
]

/** FNV-1a: kleine, stabile Streuung ohne Krypto-Anspruch (nur Farbwahl) */
export function authorTone(key: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < key.length; i++) {
    h ^= key.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0) % AUTHOR_PALETTE.length
}

function authorInitials(name: string): string {
  const parts = name.split(/[.\-_+\s]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

/**
 * Autorenzeile für eine Nachricht: nur, wenn sie einen Autor trägt, der nicht das eigene Konto ist. Ohne bekanntes
 * eigenes Konto (kein Sync) wird nichts angezeigt – dann ist alles lokal und eigen.
 * Der Name kommt aus der Mitgliederliste (directory), nie aus author_email – die setzt der Absender selbst. Eine als
 * eigene markierte Nachricht gilt nur mit gültiger eigener Signatur als eigene; sonst erscheint sie mit Warnung.
 */
export function authorView(
  meta: Record<string, unknown>,
  me: string | null | undefined,
  verdict: AuthorVerdict | undefined,
  directory: Record<string, string> = {}
): AuthorView | null {
  const author = typeof meta.author === 'string' && meta.author ? meta.author : null
  if (!author && (meta.author_unknown === true || meta.author === '') && me) return { name: t('Someone else'), email: null, initials: '?', tone: authorTone('?'), verdict: 'unverifiable', mismatch: null }
  if (!author || !me) return null
  const v = verdict ?? 'unverifiable'
  // Eigene: nur mit gültiger eigener Signatur (solange das Prüfergebnis noch lädt, ohne Zeile). Hat der Hauptprozess sie
  // als nicht von dir markiert, bleibt die Warnung „Nicht von dir“ mit dem Prüfergebnis.
  if (author === me && meta.author_unknown !== true && (verdict === undefined || v === 'verified')) return null
  const claimed = typeof meta.author_email === 'string' && meta.author_email.includes('@') ? meta.author_email.trim() : null
  const listed = directory[author] ?? null
  const email = listed ?? null
  const name = email ? email.slice(0, email.indexOf('@')) || email : t('Someone else')
  const mismatch = author === me ? 'self' : listed && claimed && listed.toLowerCase() !== claimed.toLowerCase() ? 'email' : null
  return { name, email, initials: email ? authorInitials(name) : '?', tone: authorTone((email ?? author).toLowerCase()), verdict: v, mismatch }
}

export const VERDICT_LABEL: Record<AuthorVerdict, string> = translatedLabels({
  verified: 'Sender verified',
  unverifiable: 'Sender cannot be checked',
  invalid: 'Sender not verified'
})
