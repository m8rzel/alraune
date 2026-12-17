// IPC und Hintergrunddienste für Phase 2 (Rechte, Kontingente, Thread-Steuerung). Wird in src/main/index.ts aufgerufen.
import { HARNESS_IDS } from '@shared/types'
import { emitUi } from '../bus'
import { handle } from '../ipc/handle'
import { refreshHarnesses } from '../harness/registry'
import { ollamaStatus } from '../quota/ollama'
import { listQuotas } from '../quota/service'
import { listThreadSessions, setThreadModel } from '../threads/manager'
import { claudeUserSettingsHints, readClaudeUserSettings } from './claude-user-settings'
import { enforcementFor } from './harness-args'
import { evaluateWithLevel } from './levels'
import { recheckOpenPermissionCards } from '../mcp/tools'
import { effectivePermissions, getGlobalPermissions, getPermissions, permissionContext, saveGlobalPermissions, savePermissions, setProjectLevel } from './store'

export function registerPhase2Ipc(): void {
  handle('permissions.get', (projectId) => getPermissions(projectId))
  // Nach jeder Änderung: offene Karten, die jetzt ohne Rückfrage gingen, gleich beantworten
  const recheck = <T>(v: T, projectId?: string): T => {
    recheckOpenPermissionCards(projectId)
    return v
  }
  handle('permissions.save', (projectId, patch) => recheck(savePermissions(projectId, patch, 'user'), projectId))
  handle('permissions.check', (projectId, toolName, input) => evaluateWithLevel(effectivePermissions(projectId), permissionContext(projectId, null), toolName, input ?? {}))
  handle('permissions.enforcement', (projectId) => {
    const perms = effectivePermissions(projectId)
    // ~/.claude/settings.json wird nur gelesen, nie geändert
    const claudeHints = claudeUserSettingsHints(readClaudeUserSettings(), perms.level ?? 'ask')
    return HARNESS_IDS.map((h) => {
      const e = enforcementFor(h, perms)
      if (h === 'claude-code') e.notEnforced.push(...claudeHints)
      return e
    })
  })
  // Stufe und Heikel-Liste: nur hier (Oberfläche). Kein MCP-Werkzeug und kein Koordinator-Pfad ruft diese Funktionen auf.
  handle('permissions.setLevel', (projectId, level) => recheck(setProjectLevel(projectId, level), projectId))
  handle('permissions.global.get', () => getGlobalPermissions())
  handle('permissions.global.save', (patch) => recheck(saveGlobalPermissions(patch, 'user')))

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
