// Desk buddy: a small display on the USB cable (buddy/README.md). Mixed into LeitstandApi (src/shared/ipc.ts).

export type BuddyLink = 'off' | 'none' | 'waiting' | 'unpaired' | 'code' | 'connected' | 'foreign' | 'version' | 'nokey' | 'busy' | 'forgotten'

/** Minutes until the display goes dark, 0 = never (kOffChoices in buddy/firmware/lib/buddy/settings.h). */
export const BUDDY_OFF_CHOICES = [1, 2, 5, 10, 30, 0] as const

/** Kept on the device; names as on the wire (buddy/PROTOCOL.md). */
export interface BuddySettings {
  /** Volume 0 … 100. */
  vol: number
  mute: boolean
  /** Tones: new question, thread done, failed. */
  tq: boolean
  td: boolean
  te: boolean
  /** Quiet hours, from and to in half hours since midnight. */
  quiet: boolean
  qf: number
  qt: number
  /** Brightness 10 … 100. */
  bright: number
  off: number
  /** Stays on while the cable is in. */
  cable: boolean
  lang: 'mac' | 'de' | 'en'
}

export interface BuddyPower {
  /** Cable to a computer. Whether the battery charges the device cannot tell. */
  usb: boolean
  /** null = not measured. */
  battery: boolean | null
  millivolts: number | null
  /** null while the cable is in: the charger lifts the voltage. */
  percent: number | null
}

export interface BuddyStatus {
  /** Only macOS so far. */
  supported: boolean
  enabled: boolean
  /** 'none' = no matching device on USB, 'busy' = its port cannot be opened. */
  link: BuddyLink
  paired: { id: string; pairedAt: string } | null
  /** Connected device: version of its software and whether it has its own microphone. */
  device: { firmware: string; board: string; mic: boolean } | null
  /** Without a pairing: possible devices on USB (serial numbers), to choose from. */
  candidates: string[]
  /** What the connected device reports; null without a connection or with firmware before 1.2. */
  settings: BuddySettings | null
  power: BuddyPower | null
}

export interface BuddyApi {
  'buddy.status': () => BuddyStatus
  'buddy.setEnabled': (on: boolean) => void
  /** Opens the port of this device (serial number) and asks it to show its code. */
  'buddy.pair': (serial: string) => void
  /** The six digits from the display. */
  'buddy.enterCode': (code: string) => 'ok' | 'wrong' | 'expired'
  'buddy.cancelPairing': () => void
  'buddy.unpair': () => void
  /** Changes some settings on the connected device; it reports the result. */
  'buddy.set': (change: Partial<BuddySettings>) => void
  'buddy.testTone': () => void
}
