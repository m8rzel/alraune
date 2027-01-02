// Which connector a setup chat works on. Own small file: thread manager, browser and MCP tools all read it.
import type { BrowserEngine } from '@shared/browser-engine'
import { getRepo } from '../context'

export interface ConnectorSetup {
  /** null = catalog entry that is not added yet. */
  connectorId: string | null
  catalog: { registryName: string; version: string | null; optionId: string; account: string } | null
  title: string
  /** Names of values known to be missing. */
  fields: string[]
  browser: BrowserEngine
  /** Also for the user's other computers, once it works here (catalog entries only). */
  share?: boolean
}

// Like threads.connectorsOff.<id>; does not move along with a device switch (connectors are device setup)
const key = (threadId: string) => `threads.connectorSetup.${threadId}`

export function getConnectorSetup(threadId: string | null | undefined): ConnectorSetup | null {
  return threadId ? getRepo().getSetting<ConnectorSetup | null>(key(threadId), null) : null
}

export function setConnectorSetup(threadId: string, setup: ConnectorSetup): void {
  getRepo().setSetting(key(threadId), setup)
}
