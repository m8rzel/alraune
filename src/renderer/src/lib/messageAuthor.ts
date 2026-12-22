// Who wrote a message in a shared project? Pure display logic (without React).
import type { AuthorVerdict } from '@shared/api/sync'
import { t } from '@shared/i18n'
import { translatedLabels } from './format'

export interface AuthorView {
  /** Display name: part of the email before the @ (without email: "Other person") */
  name: string
  email: string | null
  initials: string
  /** Index into AUTHOR_PALETTE, stable per email (or account) */
  tone: number
  verdict: AuthorVerdict
  /** The message names a different address than the member list – or claims to be your own without being it */
  mismatch: 'email' | 'self' | null
}

/** Background light/dark and text per tone (light-dark as in lib/format.ts) */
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

/** FNV-1a: small, stable hashing with no cryptographic claim (color choice only) */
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
 * Author line for a message: only if it carries an author that isn't your own account. Without a known
 * own account (no sync) nothing is shown – then everything is local and your own.
 * The name comes from the member list (directory), never from author_email – the sender sets that themselves. A message
 * marked as your own only counts as your own with a valid own signature; otherwise it appears with a warning.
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
  // Own: only with a valid own signature (no line while the verification result is still loading). If the main process
  // marked it as not from you, the warning "Not from you" stays with the verification result.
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
