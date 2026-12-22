// Contract of a device driver (iOS simulator, Android emulator). No Electron import, replaceable in tests.
import type { SimFrame, SimInput, SimOrientation, SimPlatform, SimSetup } from '@shared/api/simulator'
import type { UiNode } from './elements'

export class SimError extends Error {}
/** The elements cannot be read as long as the picture keeps moving; trying again at once does not help. */
export class MovingScreenError extends SimError {}

export interface DriverDevice {
  udid: string
  name: string
  runtime: string
  state: 'booted' | 'booting' | 'shutdown' | 'shutting-down'
  family: 'iphone' | 'ipad' | 'android' | 'other'
  /** Identity of the current run, new with every start; null = not running or unknown */
  boot: string | null
}

export interface UiTree {
  screen: { width: number; height: number; orientation: SimOrientation }
  root: UiNode
  /** The device says that the cursor is in a password field, whether or not one of the elements has the focus */
  secretFocus?: boolean
}

export interface StreamHandle {
  keyframe(): void
  stop(): void
}

/** Everything about one device; the id says to which platform it belongs (simPlatform) */
export interface DeviceDriver {
  /** Identity of the current run without the full list (fast) */
  bootId(udid: string): Promise<string | null>
  /** Starts the device; false = somebody else started it first */
  boot(udid: string): Promise<boolean>
  /** Waits until a started device is usable */
  ready(udid: string): Promise<void>
  /** Shuts down only this run of the device; false = it is a different run by now, nothing was done */
  shutdown(udid: string, boot: string): Promise<boolean>
  /** At quit: hand over to a process that outlives the app; never waits. Only the given runs. */
  shutdownDetached(runs: { udid: string; boot: string }[]): void
  frame(udid: string): Promise<SimFrame | null>
  tree(udid: string): Promise<UiTree>
  /** Is the cursor in a password field? Also answers while tree() cannot; null or missing = unknown, which counts as yes. */
  secretFocus?(udid: string): Promise<boolean | null>
  /** Screen size from the device type, fast (tree() takes seconds); null = unknown */
  size(udid: string): Promise<{ width: number; height: number } | null>
  /** Is input swallowed although the driver reports success? */
  inputBlocked(udid: string): Promise<boolean>
  repairInput(udid: string): Promise<void>
  input(udid: string, screen: { width: number; height: number }, input: SimInput | { type: 'tap'; x: number; y: number; seconds?: number }): Promise<void>
  paste(udid: string, text: string): Promise<void>
  rotate(udid: string, orientation: SimOrientation): Promise<void>
  appearance(udid: string, mode: 'light' | 'dark'): Promise<void>
  /** points: reduce the picture to about this size, so that its pixels are device points; without it, all pixels */
  screenshot(udid: string, opts: { points?: { width: number; height: number }; format: 'png' | 'jpg' }): Promise<Buffer>
  stream(udid: string, onFrame: (tag: number, data: Buffer) => void, onEnd: () => void): StreamHandle
  /** Small still pictures (JPEG) while something changes, for the iPhone app: every picture stands alone, so any may be left out. */
  preview(udid: string, onImage: (jpg: Buffer) => void, onEnd: () => void): StreamHandle
  record(udid: string, path: string): { stop(): Promise<void> }
  appInfo(appPath: string): Promise<{ bundleId: string; name: string; executable: string; simulator: boolean }>
  install(udid: string, appPath: string): Promise<void>
  launch(udid: string, bundleId: string): Promise<void>
  openUrl(udid: string, url: string): Promise<void>
  logs(udid: string, opts: { process: string | null; seconds: number }): Promise<string>
  /** Stop all child processes of a device (stream, input). */
  release(udid: string): void
}

/** Driver of one platform */
export interface PlatformDriver<Setup> extends DeviceDriver {
  setup(): Promise<Setup>
  list(): Promise<DriverDevice[]>
  /** Runs going on right now, also of devices that list() cannot show at the moment (SDK being updated, unreadable files) */
  liveRuns?(): string[]
}

export interface DeviceList {
  devices: DriverDevice[]
  /** Platforms that could not be read this time: nothing is known about their devices, so nothing may be concluded from their absence */
  unread: SimPlatform[]
  /** Runs that are still going on although their device may be missing above */
  runs?: string[]
}

export interface SimulatorDriver extends DeviceDriver {
  setup(): Promise<SimSetup>
  list(): Promise<DeviceList>
}
