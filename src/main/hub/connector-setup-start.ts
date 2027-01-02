// Starts the chat behind "Set up with agent" (Settings › Connectors and catalog).
import { connectorTitle } from '@shared/connector-accounts'
import { CONNECTOR_SETUP_BROWSER_KEY, type ConnectorSetupInput } from '@shared/connector-setup'
import { normalizeBrowserEngine } from '@shared/browser-engine'
import { t } from '@shared/i18n'
import type { Thread } from '@shared/types'
import { getRepo } from '../context'
import { ensureInbox } from '../threads/inbox'
import { startThread } from '../threads/manager'
import { catalogEntry } from './connector-catalog'
import type { ConnectorSetup } from './connector-setup-state'
import { assertNoHandoffNote, getConnector } from './connectors'

export async function resolveConnectorSetup(input: ConnectorSetupInput): Promise<ConnectorSetup> {
  const browser = normalizeBrowserEngine(input.browser)
  if (input.connectorId) {
    assertNoHandoffNote(input.connectorId)
    const fields = (input.fields ?? []).filter((f) => typeof f === 'string').map((f) => f.slice(0, 100)).slice(0, 20)
    return { connectorId: input.connectorId, catalog: null, title: connectorTitle(getConnector(input.connectorId)), fields, browser }
  }
  const c = input.catalog
  const entry = c ? await catalogEntry(c.registryName, c.version ?? null) : null
  if (!c || !entry?.options.some((o) => o.id === c.optionId)) throw new Error(t('Entry no longer in the MCP Registry. Please search again.'))
  return { connectorId: null, catalog: { registryName: entry.name, version: c.version ?? null, optionId: c.optionId, account: c.account ?? '' }, title: entry.title, fields: [], browser, ...(input.share === true ? { share: true } : {}) }
}

export async function startConnectorSetup(input: ConnectorSetupInput): Promise<Thread> {
  const setup = await resolveConnectorSetup(input)
  getRepo().setSetting(CONNECTOR_SETUP_BROWSER_KEY, setup.browser)
  return startThread({
    projectId: ensureInbox().id,
    title: t('Set up {name}', { name: setup.title }),
    prompt: t('Set up the connector “{name}” for me: create what it needs at the provider and enter it here.', { name: setup.title }),
    startedBy: 'user',
    connectorSetup: setup
  })
}
