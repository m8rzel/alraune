// IPC of Runa (runa.*).
import { handle } from '../ipc/handle'
import { acceptGoal, askRuna, brief, endMandate, handOver, overview, saveSettings, setMandate, setMandateActive, stopRuna, tellRuna } from './service'

export function registerRunaIpc(): void {
  handle('runa.overview', () => overview())
  handle('runa.brief', (projectId) => brief(projectId))
  handle('runa.ask', (projectId, text) => askRuna(projectId, text))
  // Answered in the background: question and answer appear in the diary (runa.updated)
  handle('runa.tell', (text) => tellRuna(text))
  handle('runa.handOver', (messageId) => handOver(messageId))
  handle('runa.acceptGoal', (messageId) => acceptGoal(messageId))
  handle('runa.mandate.save', (input) => setMandate(input))
  handle('runa.mandate.setActive', (projectId, active) => setMandateActive(projectId, active))
  handle('runa.mandate.end', (projectId) => endMandate(projectId))
  handle('runa.stop', (projectId) => stopRuna(projectId))
  handle('runa.settings.save', (patch) => saveSettings(patch))
}
