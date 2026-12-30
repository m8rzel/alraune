// Desk buddy: a small display on the USB cable (buddy/README.md). Mixed into LeitstandApi (src/shared/ipc.ts).

export type BuddyLink = 'off' | 'none' | 'waiting' | 'unpaired' | 'code' | 'connected' | 'foreign' | 'version' | 'nokey' | 'busy'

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
}
