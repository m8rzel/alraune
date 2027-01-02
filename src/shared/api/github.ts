// GitHub via the user's existing gh CLI: list repos, clone, bind to a project.
// Leitstand never signs in by itself, creates no repos on GitHub and pushes nothing here.

import type { PullRequestInfo } from '../pull-requests'
import type { Project } from '../types'

export interface GithubStatus {
  /** gh found */
  installed: boolean
  /** gh auth status successful */
  loggedIn: boolean
  /** signed-in account, if known */
  account: string | null
  /** Note for the UI (e.g. command to sign in) */
  hint: string | null
}

export interface GithubRepo {
  /** owner/name */
  nameWithOwner: string
  description: string | null
  isPrivate: boolean
  isFork: boolean
  updatedAt: string | null
  url: string
  /** Default branch, if gh provides it */
}

export interface GithubBinding {
  /** Project folder is a Git repo */
  isRepo: boolean
  /** GitHub remote (origin preferred) */
  remote: { name: string; url: string; nameWithOwner: string | null } | null
}

export interface GithubApi {
  // deviceId: on another computer of the user, with the sign-in there
  'github.status': (deviceId?: string) => GithubStatus
  /** Own repos and those of the organizations (read-only). owner empty = own account. */
  'github.repos': (owner?: string | null, deviceId?: string) => GithubRepo[]
  /** Organizations of the account (for the selection in the list). */
  'github.owners': (deviceId?: string) => string[]
  /** Clones to <parentDir>/<name> (aborts if the folder already exists) and creates the project. */
  'github.clone': (nameWithOwner: string, parentDir: string, color?: string | null) => Project
  /** GitHub binding of the project folder. */
  'github.binding': (projectId: string) => GithubBinding
  /** Adds the GitHub repo as a remote (origin, or "github" next to a foreign origin; local only, nothing pushed). */
  'github.bind': (projectId: string, nameWithOwner: string) => GithubBinding
  /** Current state of pull requests by key (owner/repo#12), at most 50; unreadable ones are missing. */
  'github.pullRequests': (keys: string[]) => Record<string, PullRequestInfo>
  /** Suggestion for the target folder when cloning (parent folder of known projects, otherwise ~/Projekte or ~). */
  'github.defaultCloneDir': () => string
}
