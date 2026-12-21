// Notfall-Wörter einer Organisation in 3 Teile aufteilen, 2 genügen zum Wiederherstellen.
// Gerechnet wird ausschließlich mit der geprüften Bibliothek shamir-secret-sharing (privy-io, Apache 2.0, Audits von
// Cure53 und Zellic). Hier wird nur kodiert: Ein Teil ist 33 Byte – 32 Byte werden zu 24 Wörtern (mit BIP39-Prüfsumme,
// damit Tippfehler auffallen), das letzte Byte ist die Kennziffer des Teils (die x-Stelle des Polynoms).
// Die Bibliothek prüft das Ergebnis nicht: Wer zusammensetzt, vergleicht die abgeleitete Identität mit der hinterlegten.
import { combine, split } from 'shamir-secret-sharing'
import { entropyToWords, recoveryToEntropy, wipe } from '@protocol'
import { t } from '@shared/i18n'

export const SHARE_COUNT = 3
export const SHARE_THRESHOLD = 2

export interface RecoveryPart {
  /** Kennziffer 1–255; gehört zu den Wörtern dazu */
  tag: number
  words: string[]
}

/** 32 Byte Wiederherstellungs-Schlüssel → 3 Teile */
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

/** Mindestens 2 Teile → 32 Byte. Wirft bei Tippfehlern; ein falscher Teil liefert unbemerkt einen anderen Schlüssel. */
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
