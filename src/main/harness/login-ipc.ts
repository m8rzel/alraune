// IPC for the harnesses' login cards. Called in src/main/index.ts.
// Only read and re-detect – never sign in itself. Plus: the user's own MCP servers per harness (only name/kind/location).
import { handle } from '../ipc/handle'
import { HARNESS_IDS } from '@shared/types'
import { listHarnessUserMcp } from '../hub/connector-import'
import { loginHintFor } from './login'
import { listHarnesses, recheckHarnesses } from './registry'

export function registerHarnessLoginIpc(): void {
  handle('harness.loginHints', async () => (await listHarnesses()).map(loginHintFor).filter((x) => x !== null))
  handle('harness.userMcp', () => listHarnessUserMcp())
  handle('harness.recheck', (ids) => recheckHarnesses((Array.isArray(ids) ? ids : []).filter((id) => (HARNESS_IDS as readonly string[]).includes(id))))
}
