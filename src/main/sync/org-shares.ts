// Split an organization's emergency words into 3 parts, 2 suffice to recover.
// Computation is done exclusively with the audited library shamir-secret-sharing (privy-io, Apache 2.0, audits by
// Cure53 and Zellic). Only encoding happens here: a part is 33 bytes – 32 bytes become 24 words (with BIP39 checksum,
// so typos get noticed), the last byte is the part's index number (the x position of the polynomial).
// The library does not check the result: whoever combines compares the derived identity with the stored one.
import { combine, split } from 'shamir-secret-sharing'
import { entropyToWords, recoveryToEntropy, wipe } from '@protocol'
import { t } from '@shared/i18n'

export const SHARE_COUNT = 3
export const SHARE_THRESHOLD = 2

export interface RecoveryPart {
  /** Index number 1–255; belongs to the words */
  tag: number
  words: string[]
}

/** 32-byte recovery key → 3 parts */
export async function splitRecovery(entropy: Uint8Array): Promise<RecoveryPart[]> {
  if (entropy.length !== 32) throw new Error(t('Recovery key has the wrong length'))
  const shares = await split(entropy, SHARE_COUNT, SHARE_THRESHOLD)
  try {
    return shares.map((s) => {
      if (s.length !== 33) throw new Error(t('Unexpected format of the parts'))
      return { tag: s[32], words: entropyToWords(s.subarray(0, 32)).split(' ') }
    })
  } finally {
    wipe(...shares)
  }
}

/** At least 2 parts → 32 bytes. Throws on typos; a wrong part silently yields a different key. */
export async function combineRecovery(parts: { tag: number; words: string }[]): Promise<Uint8Array> {
  if (parts.length < SHARE_THRESHOLD) throw new Error(t('At least {count} parts are needed', { count: SHARE_THRESHOLD }))
  const tags = new Set<number>()
  const shares: Uint8Array[] = []
  try {
    parts.forEach((p, i) => {
      if (!Number.isInteger(p.tag) || p.tag < 1 || p.tag > 255) throw new Error(t('Part {number}: the code number is a number from 1 to 255', { number: i + 1 }))
      if (tags.has(p.tag)) throw new Error(t('The same part was entered twice – please use two different parts'))
      tags.add(p.tag)
      let y: Uint8Array
      try {
        y = recoveryToEntropy(p.words)
      } catch {
        throw new Error(t("Part {number}: the words don't fit together – please check for typos", { number: i + 1 }))
      }
      const s = new Uint8Array(33)
      s.set(y)
      s[32] = p.tag
      wipe(y)
      shares.push(s)
    })
    return await combine(shares)
  } finally {
    wipe(...shares)
  }
}
