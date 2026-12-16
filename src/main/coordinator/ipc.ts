// IPC des Koordinator-Moduls: Projekt-Chat (chat.*) und Routing (routing.*).
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { acceptSuggestion, deleteRule, rejectSuggestion, resolveRouting, saveRule } from '../routing/service'
import { initCoordinator, sendChat, stopChat } from './coordinator'

export function registerCoordinatorIpc(): void {
  initCoordinator()

  handle('chat.list', (projectId) => getRepo().listMessages(projectId, null))
  handle('chat.send', (projectId, text) => {
    sendChat(projectId, text)
  })
  handle('chat.stop', (projectId) => {
    stopChat(projectId)
  })

  handle('routing.rules', (projectId) => getRepo().listRules(projectId))
  handle('routing.saveRule', (rule) => saveRule(rule, 'user'))
  handle('routing.deleteRule', (ruleId) => {
    deleteRule(ruleId, 'user')
  })
  handle('routing.suggestions', (projectId) => getRepo().listSuggestions(projectId ?? undefined))
  handle('routing.acceptSuggestion', (suggestionId) => acceptSuggestion(suggestionId))
  handle('routing.rejectSuggestion', (suggestionId) => {
    rejectSuggestion(suggestionId)
  })
  handle('routing.preview', (projectId, prompt, taskKind) => resolveRouting({ projectId, prompt, taskKind }))
}
