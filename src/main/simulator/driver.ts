// Contract of a device driver (iOS simulator today, Android emulator later). No Electron import, replaceable in tests.
import type { SimFrame, SimInput, SimOrientation, SimSetup } from '@shared/api/simulator'
import type { UiNode } from './elements'

export class SimError extends Error {}

export interface DriverDevice {
  udid: string
  name: string
  runtime: string
  state: 'booted' | 'booting' | 'shutdown' | 'shutting-down'
  family: 'iphone' | 'ipad' | 'other'
  /** Identity of the current run, new with every start; null = not running or unknown */
  boot: string | null
}

export interface UiTree {
  screen: { width: number; height: number; orientation: SimOrientation }
  root: UiNode
}

export interface StreamHandle {
  keyframe(): void
  stop(): void
}

export interface SimulatorDriver {
  setup(): Promise<SimSetup>
  list(): Promise<DriverDevice[]>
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
  /** Screen size from the device type, fast (tree() takes seconds); null = unknown */
  size(udid: string): Promise<{ width: number; height: number } | null>
  /** Is input swallowed although the driver reports success? */
  inputBlocked(udid: string): Promise<boolean>
  repairInput(udid: string): Promise<void>
  input(udid: string, screen: { width: number; height: number }, input: SimInput | { type: 'tap'; x: number; y: number; seconds?: number }): Promise<void>
  paste(udid: string, text: string): Promise<void>
  rotate(udid: string, orientation: SimOrientation): Promise<void>
  appearance(udid: string, mode: 'light' | 'dark'): Promise<void>
  screenshot(udid: string, opts: { scale: number; format: 'png' | 'jpg' }): Promise<Buffer>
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
