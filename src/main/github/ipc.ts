// IPC github.*: GitHub via the user's gh CLI (see service.ts).
import { onDevice } from '../handoff/peers'
import { handle } from '../ipc/handle'
import { notePullRequestStates } from '../review/arrived'
import { pullRequestStates } from './pull-requests'
import { bindProject, cloneAsProject, defaultCloneDir, githubStatus, listOwners, listRepos, projectBinding, sweepClones } from './service'

export function registerGithubIpc(): void {
  sweepClones()
  handle('github.status', (deviceId) => onDevice(deviceId, 'github.status', [], githubStatus))
  handle('github.repos', (owner, deviceId) => onDevice(deviceId, 'github.repos', [owner ?? null], () => listRepos(owner)))
  handle('github.owners', (deviceId) => onDevice(deviceId, 'github.owners', [], listOwners))
  handle('github.clone', (nameWithOwner, parentDir, color) => cloneAsProject(nameWithOwner, parentDir, color ?? undefined))
  handle('github.binding', (projectId) => projectBinding(projectId))
  handle('github.bind', (projectId, nameWithOwner) => bindProject(projectId, nameWithOwner))
  handle('github.pullRequests', async (keys) => {
    const states = await pullRequestStates(keys)
    void notePullRequestStates(states).catch((err) => console.warn('[github] Project folder after the merge:', err))
    return states
  })
  handle('github.defaultCloneDir', () => defaultCloneDir())
}
