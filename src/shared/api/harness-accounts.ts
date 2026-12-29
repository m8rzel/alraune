// IPC channels and types: several accounts per harness. Mixed into LeitstandApi (src/shared/ipc.ts).
// Alraune only stores a name and a folder per account. The login itself belongs to the CLI (keychain or its own file).
import type { HarnessId, HarnessInfo } from '../types'

/** Harnesses that support several accounts so far. */
export const ACCOUNT_HARNESSES: HarnessId[] = ['claude-code', 'codex']
export const supportsAccounts = (h: HarnessId): boolean => ACCOUNT_HARNESSES.includes(h)

/** The login the CLI uses without Alraune. Always present, cannot be removed. */
export const MAIN_ACCOUNT = 'main'

/** Key for limits and fill levels: the main account keeps the plain harness ID, so existing data stays valid. */
export const accountKey = (h: HarnessId, accountId: string = MAIN_ACCOUNT): string => (accountId === MAIN_ACCOUNT ? h : `${h}@${accountId}`)

/** State of one account as the CLI reports it. */
export interface HarnessAccountInfo {
  id: string
  label: string
  /** Used for the coordinator and all threads unless the project fixes one or the user chose one in the thread. */
  isDefault: boolean
  status: HarnessInfo['status']
  loggedIn: boolean | null
  plan: string | null
  /** Address the CLI reports for the login; only kept in memory. */
  email: string | null
  /** Command that signs this account in, run by the user in the terminal. */
  loginCommand: string
  /** Entries this account keeps for itself instead of sharing them with the main account (e.g. "settings.json"). */
  ownFiles: string[]
}

export interface ThreadAccount {
  accountId: string
  /** 'project' = fixed in the project settings, the thread cannot switch. 'thread' = chosen there by the user. 'default' = follows the default. */
  source: 'project' | 'thread' | 'default'
}

export interface HarnessAccountsApi {
  /** Creates the account folder, copies the login command and opens a terminal. The user runs the command. */
  'accounts.add': (harness: HarnessId, label: string) => { id: string; command: string; opened: boolean }
  /** Opens a terminal with the login command of an existing account in the clipboard. */
  'accounts.login': (harness: HarnessId, accountId: string) => { command: string; opened: boolean }
  'accounts.rename': (harness: HarnessId, accountId: string, label: string) => void
  /** Signs the account out through the CLI and removes its folder. Shared settings and chats stay. */
  'accounts.remove': (harness: HarnessId, accountId: string) => { keptDir: string | null }
  'accounts.setDefault': (harness: HarnessId, accountId: string) => void
  /** Fixed account of a project per harness; a missing entry = follow the default. */
  'accounts.project': (projectId: string) => Partial<Record<HarnessId, string>>
  'accounts.setProject': (projectId: string, harness: HarnessId, accountId: string | null) => void
  /** Account the next message of this thread uses, per harness that supports accounts. */
  'accounts.thread': (threadId: string) => Partial<Record<HarnessId, ThreadAccount>>
  /** Applies from the next message on. */
  'accounts.setThread': (threadId: string, harness: HarnessId, accountId: string) => void
}
