// IPC for several accounts per harness. Called from src/main/index.ts.
// Alraune never signs in itself: it puts the command on the clipboard and opens a terminal, the user runs it.
import { homedir } from 'node:os'
import { clipboard } from 'electron'
import { ACCOUNT_HARNESSES, MAIN_ACCOUNT, type ThreadAccount } from '@shared/api/harness-accounts'
import type { HarnessId } from '@shared/types'
import { t } from '@shared/i18n'
import { emitUi } from '../bus'
import { getRepo } from '../context'
import { handle } from '../ipc/handle'
import { assertProjectUnlocked, assertThreadUnlocked } from '../services/locks'
import { accountInUse, chooseThreadAccount, currentThreadAccount, prewarmThread } from '../threads/manager'
import { accountEnv, accountLoginCommand, addAccount, codexCredentialArgs, extraAccounts, projectAccounts, removeAccount, renameAccount, setDefaultAccount, setProjectAccount } from './accounts'
import { LOGIN_COMMANDS } from './login'
import { openTerminal } from './open-terminal'
import { getAdapter, recheckHarnesses } from './registry'
import { findBinary, runQuiet } from './util'

async function openLogin(harness: HarnessId, accountId: string): Promise<{ command: string; opened: boolean }> {
  const account = extraAccounts(harness).find((a) => a.id === accountId)
  if (!account && accountId !== MAIN_ACCOUNT) throw new Error(t('This account no longer exists'))
  const command = account ? accountLoginCommand(harness, account.dir) : LOGIN_COMMANDS[harness].command
  clipboard.writeText(command)
  return { command, opened: await openTerminal(homedir()) }
}

/** The CLI removes its own login (also from the keychain); without it only the folder would be gone. */
async function signOut(harness: HarnessId, dir: string): Promise<void> {
  const bin = findBinary(harness === 'codex' ? 'codex' : 'claude')
  if (!bin) return
  await runQuiet(bin, harness === 'codex' ? [...codexCredentialArgs(), 'logout'] : ['auth', 'logout'], undefined, accountEnv(harness, { dir }))
}

export function registerHarnessAccountsIpc(): void {
  handle('accounts.add', async (harness, label) => {
    const { id } = addAccount(harness, String(label ?? ''))
    await recheckHarnesses([harness])
    return { id, ...(await openLogin(harness, id)) }
  })
  handle('accounts.login', (harness, accountId) => openLogin(harness, accountId))
  handle('accounts.rename', async (harness, accountId, label) => {
    renameAccount(harness, accountId, String(label ?? ''))
    await recheckHarnesses([harness])
  })
  handle('accounts.remove', async (harness, accountId) => {
    if (accountInUse(accountId)) throw new Error(t('A thread is running with this account. Stop it first.'))
    const account = extraAccounts(harness).find((a) => a.id === accountId)
    await getAdapter(harness).discardWarm?.()
    if (account) await signOut(harness, account.dir)
    const keptDir = removeAccount(harness, accountId)
    await recheckHarnesses([harness])
    return { keptDir }
  })
  handle('accounts.setDefault', async (harness, accountId) => {
    setDefaultAccount(harness, accountId)
    await recheckHarnesses([harness])
  })
  handle('accounts.project', (projectId) => projectAccounts(projectId))
  handle('accounts.setProject', (projectId, harness, accountId) => {
    if (!getRepo().getProject(projectId)) throw new Error(t('Project not found'))
    // Saved in the locked copy here, the choice would have no effect
    assertProjectUnlocked(projectId)
    setProjectAccount(projectId, harness, accountId)
    emitUi({ type: 'project.updated', projectId })
  })
  handle('accounts.thread', (threadId) => {
    const thread = getRepo().getThread(threadId)
    if (!thread) return {}
    const out: Partial<Record<HarnessId, ThreadAccount>> = {}
    for (const h of ACCOUNT_HARNESSES) out[h] = currentThreadAccount(thread, h)
    return out
  })
  handle('accounts.setThread', (threadId, harness, accountId) => {
    // A handed-off project locks only its own row, a chat without a project the thread's
    const thread = getRepo().getThread(threadId)
    if (thread) assertProjectUnlocked(thread.projectId)
    assertThreadUnlocked(threadId)
    chooseThreadAccount(threadId, harness, accountId)
    void prewarmThread(threadId)
  })
}
