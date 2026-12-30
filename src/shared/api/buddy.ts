// Desk buddy: a small display on the USB cable or in the home network (buddy/README.md). Mixed into LeitstandApi (src/shared/ipc.ts).

export type BuddyLink = 'off' | 'none' | 'waiting' | 'unpaired' | 'code' | 'connected' | 'foreign' | 'version' | 'nokey' | 'busy' | 'forgotten' | 'taken'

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
  wifi: boolean
  lang: 'mac' | 'de' | 'en'
}

export interface BuddyNetwork {
  name: string
  /** 1 … 4, 0 = not around right now. */
  bars: number
  open: boolean
  /** The device knows its password; the Mac does not. */
  kept: boolean
}

export interface BuddyWifi {
  radio: 'off' | 'idle' | 'joining' | 'online'
  name: string | null
  bars: number
  /** The first four concern the network, the others the way from there to the Mac (buddy/PROTOCOL.md). */
  problem: 'password' | 'missing' | 'address' | 'failed' | 'mac' | 'closed' | 'apart' | 'key' | null
  scanning: boolean
  networks: BuddyNetwork[]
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
  wifi: BuddyWifi | null
  /** How it is connected right now. */
  way: 'cable' | 'air' | null
  /** May it connect without a cable? */
  wireless: boolean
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
  /** Connection without a cable on or off; the paired device learns the way to this Mac over the current connection. */
  'buddy.setWireless': (on: boolean) => void
  'buddy.wifiScan': () => void
  /** Passes the password on to the device, which keeps the network once it worked. Without one: a kept or open network. */
  'buddy.wifiJoin': (name: string, password?: string) => void
  'buddy.wifiForget': (name: string) => void
}
