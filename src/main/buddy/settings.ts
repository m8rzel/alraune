// Settings of the desk buddy as they travel over the wire. The device keeps them; here they are only checked, in both directions:
// what a device reports is untrusted, and what the window asks for must not reach the device unchecked.
import { BUDDY_OFF_CHOICES, type BuddySettings } from '@shared/api/buddy'

const range = (low: number, high: number) => (v: unknown): boolean => Number.isInteger(v) && Number(v) >= low && Number(v) <= high
const flag = (v: unknown): boolean => typeof v === 'boolean'

const VALID: { [K in keyof BuddySettings]: (v: unknown) => boolean } = {
  vol: range(0, 100),
  mute: flag,
  tq: flag,
  td: flag,
  te: flag,
  quiet: flag,
  qf: range(0, 47),
  qt: range(0, 47),
  bright: range(10, 100),
  off: (v) => (BUDDY_OFF_CHOICES as readonly unknown[]).includes(v),
  cable: flag,
  wifi: flag,
  lang: (v) => v === 'mac' || v === 'de' || v === 'en'
}

/** Only the known settings with valid values. */
export function validSettings(o: Record<string, unknown>): Partial<BuddySettings> {
  return Object.fromEntries(Object.entries(VALID).flatMap(([k, ok]) => (Object.hasOwn(o, k) && ok(o[k]) ? [[k, o[k]]] : [])))
}

/** The complete set from the device; null if anything is missing or wrong. */
export function readSettings(o: Record<string, unknown>): BuddySettings | null {
  const s = validSettings(o)
  return Object.keys(s).length === Object.keys(VALID).length ? (s as BuddySettings) : null
}
