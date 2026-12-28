// IPC github.*: GitHub via the user's gh CLI (see service.ts).
import { handle } from '../ipc/handle'
import { pullRequestStates } from './pull-requests'
import { bindProject, cloneAsProject, defaultCloneDir, githubStatus, listOwners, listRepos, projectBinding } from './service'

export function registerGithubIpc(): void {
  handle('github.status', () => githubStatus())
  handle('github.repos', (owner) => listRepos(owner))
  handle('github.owners', () => listOwners())
  handle('github.clone', (nameWithOwner, parentDir, color) => cloneAsProject(nameWithOwner, parentDir, color ?? undefined))
  handle('github.binding', (projectId) => projectBinding(projectId))
  handle('github.bind', (projectId, nameWithOwner) => bindProject(projectId, nameWithOwner))
  handle('github.pullRequests', (keys) => pullRequestStates(keys))
  handle('github.defaultCloneDir', () => defaultCloneDir())
}
