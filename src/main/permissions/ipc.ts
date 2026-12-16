// IPC und Hintergrunddienste für Phase 2 (Rechte, Kontingente, Thread-Steuerung). Wird in src/main/index.ts aufgerufen.
import { HARNESS_IDS } from '@shared/types'
import { emitUi } from '../bus'
import { handle } from '../ipc/handle'
import { refreshHarnesses } from '../harness/registry'
import { ollamaStatus } from '../quota/ollama'
import { listQuotas } from '../quota/service'
import { listThreadSessions, setThreadModel } from '../threads/manager'
import { enforcementFor } from './harness-args'
import { evaluatePermission } from './rules'
import { getPermissions, permissionContext, savePermissions } from './store'

export function registerPhase2Ipc(): void {
  handle('permissions.get', (projectId) => getPermissions(projectId))
  handle('permissions.save', (projectId, patch) => savePermissions(projectId, patch, 'user'))
  handle('permissions.check', (projectId, toolName, input) => evaluatePermission(getPermissions(projectId), permissionContext(projectId, null), toolName, input ?? {}))
  handle('permissions.enforcement', (projectId) => {
    const perms = getPermissions(projectId)
    return HARNESS_IDS.map((h) => enforcementFor(h, perms))
  })

  handle('quota.list', () => listQuotas())
  handle('quota.refresh', async () => {
    await ollamaStatus(true)
    await refreshHarnesses().catch(() => [])
    emitUi({ type: 'harness.updated' })
    return listQuotas()
  })
  handle('ollama.status', () => ollamaStatus())

  handle('threads.setModel', (threadId, model, effort, forHarness) => setThreadModel(threadId, model, effort, forHarness))
  handle('threads.sessions', (threadId) => listThreadSessions(threadId))
}
