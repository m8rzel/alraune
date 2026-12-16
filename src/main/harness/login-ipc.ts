// IPC für Login-Karten der Harnesses. Wird in src/main/index.ts aufgerufen.
// Nur lesen und neu erkennen – nie selbst anmelden.
import { handle } from '../ipc/handle'
import { HARNESS_IDS } from '@shared/types'
import { loginHintFor } from './login'
import { listHarnesses, recheckHarnesses } from './registry'

export function registerHarnessLoginIpc(): void {
  handle('harness.loginHints', async () => (await listHarnesses()).map(loginHintFor).filter((x) => x !== null))
  handle('harness.recheck', (ids) => recheckHarnesses((Array.isArray(ids) ? ids : []).filter((id) => (HARNESS_IDS as readonly string[]).includes(id))))
}
