// "Set up with agent": a chat whose agent creates what a connector needs at the provider (app, key) in the browser and
// enters it in Alraune. Shared by the main process and the UI.
import type { ConnectorView } from './api/hub'
import type { BrowserEngine } from './browser-engine'

/** Browser chosen last for setup chats (separate from "Browser for tests"). */
export const CONNECTOR_SETUP_BROWSER_KEY = 'connectors.setupBrowser'

export interface ConnectorSetupInput {
  /** Existing connector … */
  connectorId?: string
  /** … or a catalog entry that is not added yet. */
  catalog?: { registryName: string; version?: string | null; optionId: string; account?: string }
  /** Names of values known to be missing (a taken-over connector loses them once it is approved). */
  fields?: string[]
  browser: BrowserEngine
  /** Catalog entry: add it on the user's other computers too, once it works. */
  share?: boolean
}

/** Does this connector still need something entered by hand (key, own client, corrected address)? */
export function needsManualSetup(c: Pick<ConnectorView, 'headers' | 'env' | 'status' | 'auth' | 'oauth' | 'handoffFrom'>): boolean {
  if ([...c.headers, ...c.env].some((e) => !e.hasValue)) return true
  // Taken over and not approved yet: the address or command has to be reviewed first
  if (c.handoffFrom) return false
  if (c.auth === 'oauth') return !!c.oauth?.error
  return c.status === 'error'
}
