// IPC of the coordinator module: project chat (chat.*) and routing (routing.*).
import { addressesRuna } from '@shared/api/runa'
import { getRepo } from '../context'
import { deleteUserMessage } from '../messages/delete'
import { editUserMessage } from '../messages/edit'
import { toggleUserReaction } from '../messages/reactions'
import { handle } from '../ipc/handle'
import { acceptSuggestion, deleteRule, rejectSuggestion, resolveRouting, saveRule } from '../routing/service'
import { askRuna, noteUserMessage } from '../runa/service'
import { initAutoReply } from './auto-reply'
import { coordinatorChoiceFor, getCoordinatorDefault, initCoordinator, prewarmChat, sendChat, setCoordinatorDefault, setProjectCoordinator, stopChat } from './coordinator'
import { t } from '@shared/i18n'

export function registerCoordinatorIpc(): void {
  initCoordinator()
  // Coordinator speaks up on its own when threads finish, ask or fail (can be switched off per project)
  initAutoReply()

  handle('chat.list', (projectId, limit = 5000) => getRepo().listMessages(projectId, null, limit))
  handle('chat.send', (projectId, text) => {
    // "@Runa …" goes to her, everything else to the coordinator
    if (addressesRuna(text)) askRuna(projectId, text)
    else {
      noteUserMessage(projectId)
      sendChat(projectId, text)
    }
  })
  handle('chat.stop', (projectId) => {
    stopChat(projectId)
  })
  handle('chat.prewarm', (projectId) => {
    prewarmChat(projectId)
  })
  handle('messages.react', (messageId, emoji) => toggleUserReaction(messageId, emoji))
  handle('messages.delete', (messageId) => deleteUserMessage(messageId))
  handle('messages.edit', (messageId, text) => editUserMessage(messageId, text))

  handle('coordinator.effective', (projectId) => {
    const p = getRepo().getProject(projectId)
    if (!p) throw new Error(t('Project not found'))
    return coordinatorChoiceFor(p)
  })
  handle('coordinator.set', (projectId, choice) => setProjectCoordinator(projectId, choice))
  handle('coordinator.default', () => getCoordinatorDefault())
  handle('coordinator.setDefault', (choice) => setCoordinatorDefault(choice))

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
