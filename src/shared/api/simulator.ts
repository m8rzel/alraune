// IPC channels and types of the simulator tab and the sim_* tools (src/main/simulator). Mixed into LeitstandApi.

export type SimOrientation = 'portrait' | 'landscape-left' | 'landscape-right' | 'portrait-upside-down'

export type SimPlatform = 'ios' | 'android'
/** Ids of Android devices begin with this; all others are iOS simulators */
export const ANDROID_PREFIX = 'avd:'
export const simPlatform = (udid: string): SimPlatform => (udid.startsWith(ANDROID_PREFIX) ? 'android' : 'ios')

export interface SimDevice {
  udid: string
  name: string
  /** e.g. "iOS 27.2", "Android 17" */
  runtime: string
  state: 'booted' | 'booting' | 'shutdown' | 'shutting-down'
  family: 'iphone' | 'ipad' | 'android' | 'other'
  /** Thread that currently uses the device in this app, if any. */
  threadId: string | null
  threadTitle: string | null
  /** Started by this app: only these are ever shut down automatically. */
  startedHere: boolean
}

/** What is missing before the iPhone simulator can be used. */
export interface SimSetupIos {
  /** false = not a Mac */
  supported: boolean
  xcode: boolean
  runtime: boolean
  helper: boolean
  helperVersion: string | null
}

/** What is missing before an Android emulator can be used. */
export interface SimSetupAndroid {
  /** Folder of the SDK */
  sdk: string | null
  adb: boolean
  emulator: boolean
  /** Is there at least one virtual phone or tablet? */
  device: boolean
}

export interface SimSetup {
  ios: SimSetupIos
  android: SimSetupAndroid
}
export const iosReady = ({ ios: s }: SimSetup): boolean => s.supported && s.xcode && s.runtime && s.helper
export const androidReady = ({ android: s }: SimSetup): boolean => !!s.sdk && s.adb && s.emulator && s.device

export interface SimFrameButton {
  /** Name understood by the driver, e.g. "power", "volume-up" */
  name: string
  side: 'left' | 'right'
  /** Upper end of the button in frame points */
  y: number
  /** Without: the usual length on an iPhone */
  length?: number
}

/** Device frame. iPhone: rendered from the user's own Xcode at runtime (nothing of it is shipped with the app). Android: drawn by this app. */
export interface SimFrame {
  width: number
  height: number
  screen: { x: number; y: number; width: number; height: number }
  cornerRadius: number
  image: string | null
  buttons: SimFrameButton[]
}

export interface SimSession {
  threadId: string
  projectId: string
  device: SimDevice
  /** Screen size in device points, always in the unrotated (portrait) axes. */
  screen: { width: number; height: number }
  orientation: SimOrientation
  frame: SimFrame | null
  /** Changes whenever a device is attached; the tab opens by itself once per value. */
  openedAt: string
  /** true = opened by the agent (sim_open) */
  byAgent: boolean
  /** What the agent is doing right now; null = it is not using the device. */
  agentStep: string | null
  recording: boolean
  /** Input is swallowed by Xcode's Device Hub until the input surface is repaired. */
  inputBlocked: boolean
}

export type SimInput =
  /** edge: the finger started at the edge of the screen (system gesture such as home or back) */
  | { type: 'down' | 'move' | 'up'; x: number; y: number; edge?: 'left' | 'top' | 'right' | 'bottom' }
  /** Two fingers (pinch) */
  | { type: 'down2' | 'move2' | 'up2'; x1: number; y1: number; x2: number; y2: number }
  /** Complete finger movement */
  | { type: 'swipe'; x: number; y: number; x2: number; y2: number; seconds: number }
  /** Physical key (KeyboardEvent.code). text: the character it typed; Android uses it, because the device does not know the keyboard */
  | { type: 'key'; code: string; modifiers: ('shift' | 'control' | 'option' | 'command')[]; text?: string }
  | { type: 'button'; name: string }

export interface SimElementInfo {
  role: string
  label: string
  value: string
  identifier: string
  frame: { x: number; y: number; width: number; height: number }
}

/** Saved picture or video of the device */
export interface SimCapture {
  path: string
  name: string
}

export interface SimGrant {
  projectId: string
  udid: string
  label: string
  createdAt: string
  createdBy: string | null
}

/** Device as the iPhone app sees it (src/main/simulator/remote.ts); without titles of other threads */
export interface SimRemoteDevice {
  udid: string
  name: string
  runtime: string
  running: boolean
  /** Why it cannot be opened from the iPhone; null = it can */
  blocked: 'in-use' | 'elsewhere' | null
  platform: SimPlatform
}

export interface SimRemoteSession {
  udid: string
  platform: SimPlatform
  name: string
  runtime: string
  screen: { width: number; height: number }
  orientation: SimOrientation
  /** Without the picture, which is fetched once per device */
  frame: Omit<SimFrame, 'image' | 'buttons'> | null
  openedAt: string
  agentStep: string | null
  inputBlocked: boolean
}

export interface SimRemoteState {
  /** false = no simulator for this thread (neither a Mac nor an Android SDK, or the thread works in Docker or over SSH) */
  available: boolean
  /** What is missing for the iPhone simulator; null also if Android can be used */
  missing: 'xcode' | 'runtime' | 'helper' | null
  session: SimRemoteSession | null
  /** Name of the device that is being started from the iPhone */
  opening: string | null
  /** Why the last start from the iPhone failed */
  error: string | null
  devices: SimRemoteDevice[]
}

export interface SimulatorApi {
  'sim.setup': () => SimSetup
  'sim.devices': () => SimDevice[]
  'sim.session': (threadId: string) => SimSession | null
  /** The user picks a device for the thread (starts it if necessary). */
  'sim.attach': (threadId: string, udid: string) => SimSession
  'sim.detach': (threadId: string) => void
  'sim.shutdown': (threadId: string, udid: string) => void
  /** Live picture to the calling window until sim.unwatch (frames arrive via PreloadBridge.onSim). */
  'sim.watch': (threadId: string) => void
  'sim.unwatch': (threadId: string) => void
  /** Ask for a complete picture (after dropped frames). */
  'sim.keyframe': (threadId: string) => void
  'sim.input': (threadId: string, input: SimInput) => void
  /** null = text from the Mac's clipboard */
  'sim.paste': (threadId: string, text: string | null) => void
  'sim.rotate': (threadId: string, orientation: SimOrientation) => void
  'sim.appearance': (threadId: string, mode: 'light' | 'dark') => void
  /** Restarts the device's home screen so that input works again; running apps in the simulator close. */
  'sim.repairInput': (threadId: string) => void
  /** Saves a picture and also copies it to the clipboard. */
  'sim.photo': (threadId: string, copy: boolean) => SimCapture
  'sim.record': (threadId: string, on: boolean) => SimCapture | null
  'sim.elementAt': (threadId: string, x: number, y: number) => SimElementInfo | null
  'sim.reveal': (path: string) => void
  'sim.grants': (projectId: string) => SimGrant[]
  'sim.revokeGrant': (projectId: string, udid: string) => void
}

/** 'avc1.640033' from the avcC record (profile, constraints, level) */
export function codecOf(avcc: Uint8Array): string {
  return 'avc1.' + [avcc[1], avcc[2], avcc[3]].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Tags of the H.264 stream (binary, only to windows that watch). */
export const SIM_TAG = { config: 1, key: 2, delta: 3, still: 4 } as const
export const SIM_FRAME_CHANNEL = 'leitstand:sim'
export interface SimFrameEvent {
  threadId: string
  tag: number
  data: Uint8Array
}

export type SimAction = 'open' | 'run' | 'snapshot' | 'tap' | 'swipe' | 'type' | 'button' | 'screenshot' | 'logs' | 'url' | 'close'

/** meta of a message kind 'activity' with activity 'simulator' */
export interface SimActivityMeta {
  activity: 'simulator'
  action: SimAction
  device: string
  thumbnail?: string
  steps: { action: SimAction; detail?: string; at: string }[]
}
