// IPC channels and types for phase 3: built-in browser window and app control via accessibility (scaffold).
// Mixed into LeitstandApi (src/shared/ipc.ts).
import type { BrowserEngine, BrowserEngineInfo } from '../browser-engine'
import type { ExtensionStatus } from '../extension-bridge'

/** One step in the browser (one tool action of a thread). */
export type BrowserAction = 'open' | 'snapshot' | 'click' | 'type' | 'screenshot' | 'back' | 'close' | 'blocked'

export interface BrowserActivityStep {
  action: BrowserAction
  url: string | null
  title: string | null
  /** Short addition, e.g. label of the clicked element. */
  detail?: string
  at: string
}

/**
 * meta of a message kind 'activity' with activity 'browser'.
 * Several consecutive steps are combined in one message (steps).
 */
export interface BrowserActivityMeta {
  activity: 'browser'
  /** Last action (for the card's header line). */
  action: BrowserAction
  url: string | null
  title: string | null
  /** Small thumbnail as a data: URL (JPEG), only for screenshots. */
  thumbnail?: string
  /** Key of the browser window (thread ID or project:<id>), for bringing it to the front. */
  windowKey: string
  steps: BrowserActivityStep[]
}

/** meta of a message kind 'activity' with activity 'app' (app control via accessibility). */
export interface AppControlActivityMeta {
  activity: 'app'
  /** Last action; 'status' = status check only (card "Permission missing" or "ready"). */
  action: AppControlAction
  trusted: boolean
  platform: string
  missing: string[]
  /** Controlled app (display name), for actions. */
  app?: string | null
  /** Consecutive steps of the same app in one card. */
  steps?: AppControlStep[]
}

export type AppControlAction = 'status' | 'list' | 'focus' | 'tree' | 'click' | 'type' | 'blocked'

export interface AppControlStep {
  action: AppControlAction
  /** Short addition, e.g. element path and role. */
  detail?: string
  at: string
}

/** Permanent permission of a project for an app. */
export interface AppControlGrant {
  projectId: string
  /** Key: bundle ID (or lowercase name if there is none). */
  app: string
  label: string
  createdAt: string
  createdBy: string | null
}

/** Permanently stored permission of a project for a website. */
export interface BrowserOriginGrant {
  projectId: string
  /** Website key, e.g. "example.com" or "localhost:5173". */
  site: string
  createdAt: string
  createdBy: string | null
}

export interface AppControlStatus {
  /** macOS? Otherwise there is no accessibility control. */
  supported: boolean
  /** Accessibility permission granted to Leitstand (only queried, never requested). */
  trusted: boolean
  /** What is missing, as short German sentences. Empty = ready (except for the actions not yet built). */
  missing: string[]
  /** Actions are still a scaffold. */
  actionsBuilt: boolean
}

export interface BrowserApi {
  /** Brings the browser window of a thread (or project:<id>) to the front. false = none open. */
  'browser.focus': (windowKey: string) => boolean
  'browser.grants': (projectId: string) => BrowserOriginGrant[]
  'browser.revokeGrant': (projectId: string, site: string) => void
  /** Browser for the browser tools (Settings › Permissions › Browser for tests). */
  'browser.engine': () => BrowserEngineInfo
  /** Switching closes all open browser windows and tabs. */
  'browser.setEngine': (engine: BrowserEngine) => BrowserEngineInfo
  /** Download the own test Chrome (Chrome for Testing) if it is missing; progress via browser.engine. */
  'browser.installTestChrome': () => BrowserEngineInfo
  /** Chrome modes: own window per thread instead of a tab (applies to newly opened ones). */
  'browser.setChromeWindowPerThread': (on: boolean) => BrowserEngineInfo
  /** Minutes without a browser tool after which the test Chrome is quit. */
  'browser.setTestChromeIdle': (minutes: number) => BrowserEngineInfo
  /** Cursor and status bar in the controlled page on/off; off removes them from open windows. */
  'browser.setOverlay': (on: boolean) => BrowserEngineInfo
  /** Opens chrome://inspect/#remote-debugging in Chrome. false = Chrome missing or could not be opened. */
  'browser.openChromeInspect': () => boolean
  /** Chrome extension: set up/connected, folder for loading */
  'browser.extensionStatus': () => ExtensionStatus
  /** Only on click: create host program + host manifest, copy the extension into the data folder */
  'browser.installExtensionHost': () => ExtensionStatus
  'browser.revealExtension': () => boolean
  'browser.openChromeExtensions': () => boolean
  'appControl.status': () => AppControlStatus
  /** Only opens System Settings (Privacy → Accessibility), changes nothing. */
  'appControl.openSettings': () => void
  /** Permanent app permissions of a project. */
  'appControl.grants': (projectId: string) => AppControlGrant[]
  'appControl.revokeGrant': (projectId: string, app: string) => void
}
