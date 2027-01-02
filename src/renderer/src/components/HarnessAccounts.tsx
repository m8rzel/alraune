// Settings → Harnesses: the accounts of one harness (Claude Code, Codex) below its row – add, sign in, default, rename, remove.
// Alraune only creates the account's folder and shows the command; the user signs in in their own terminal.
import { useState, type ReactNode } from 'react'
import { t } from '@shared/i18n'
import { KeyRound, MoreHorizontal, Pencil, Plus, Star, TerminalSquare, Trash2 } from 'lucide-react'
import { MAIN_ACCOUNT, supportsAccounts, type HarnessAccountInfo, type ThreadAccount } from '@shared/api/harness-accounts'
import type { HarnessQuota } from '@shared/api/phase2'
import { harnessInfoFor, quotaFor } from '@shared/harness-pick'
import type { HarnessId, HarnessInfo, Message } from '@shared/types'
import { HARNESS_LABELS } from '@shared/types'
import { PRODUCT_NAME } from '@shared/brand'
import { act, run, useApi } from '../lib/api'
import { toast } from '../lib/toast'
import { confirmDialog, Select } from './controls'
import { CommandLine, useLoginRecheck } from './HarnessLoginCard'
import { HarnessLogo, HarnessStateDot, harnessState, harnessStateLabel } from './HarnessLogo'
import { MenuButton, type MenuEntry } from './Menu'
import { Button, Field, Modal, Pill, Spinner, inputCls } from './ui'

/** Plan and address, as far as the CLI reports them. */
export const accountSub = (a: HarnessAccountInfo): string => [a.plan, a.email].filter(Boolean).join(' · ')

/** Signing in and adding an account with their dialogs; the settings and the picker in the composer use the same ones. */
export function useAccountLogin(harness: HarnessId, accounts: HarnessAccountInfo[]): { openLogin: (a: HarnessAccountInfo) => Promise<void>; add: () => void; dialogs: ReactNode } {
  const [adding, setAdding] = useState(false)
  const [login, setLogin] = useState<string | null>(null)
  const openLogin = async (a: HarnessAccountInfo) => {
    setLogin(a.id)
    const res = await act('accounts.login', harness, a.id)
    if (res && !res.opened) toast.error(t('Terminal couldn’t be opened – the command is on the clipboard'))
  }
  const current = accounts.find((a) => a.id === login)
  return {
    openLogin,
    add: () => setAdding(true),
    dialogs: (
      <>
        {adding && (
          <AddDialog
            harness={harness}
            onClose={() => setAdding(false)}
            onAdded={(id) => {
              setAdding(false)
              setLogin(id)
            }}
          />
        )}
        {current && <LoginDialog harness={harness} account={current} onOpen={() => openLogin(current)} onClose={() => setLogin(null)} />}
      </>
    )
  }
}

export function HarnessAccounts({ h, quotas }: { h: HarnessInfo; quotas: HarnessQuota[] | undefined }) {
  const accounts = h.accounts ?? []
  const { openLogin, add, dialogs } = useAccountLogin(h.id, accounts)
  const [renaming, setRenaming] = useState<HarnessAccountInfo | null>(null)
  if (!supportsAccounts(h.id) || !h.installed) return null

  const remove = async (a: HarnessAccountInfo) => {
    const ok = await confirmDialog(t('“{account}” is signed out on this computer. Chats and settings stay; threads with this account continue with the default account.', { account: a.label }), {
      title: t('Remove account'),
      confirmLabel: t('Remove'),
      danger: true
    })
    if (!ok) return
    const res = await act('accounts.remove', h.id, a.id)
    if (!res) return
    toast.success(res.keptDir ? t('Account removed. Its folder contains chats of its own and was kept: {path}', { path: res.keptDir }) : t('Account removed'))
  }
  const menu = (a: HarnessAccountInfo): MenuEntry[] => [
    { label: t('Use as default'), icon: <Star size={14} />, disabled: a.isDefault ? t('Already the default') : false, onSelect: () => void run('accounts.setDefault', h.id, a.id) },
    { label: a.status === 'not_logged_in' ? t('Sign in in Terminal …') : t('Sign in again …'), icon: <KeyRound size={14} />, onSelect: () => void openLogin(a) },
    { label: t('Rename …'), icon: <Pencil size={14} />, onSelect: () => setRenaming(a) },
    ...(a.id === MAIN_ACCOUNT ? [] : [{ kind: 'separator' } as MenuEntry, { label: t('Remove …'), icon: <Trash2 size={14} />, danger: true, onSelect: () => void remove(a) } as MenuEntry])
  ]

  return (
    <div className="flex flex-col gap-1.5 px-4 pb-3.5 pl-[66px]" data-testid={`accounts-${h.id}`}>
      {accounts.length > 0 && (
        <div className="flex flex-col overflow-hidden rounded-xl border border-line">
          {accounts.map((a) => {
            const info = harnessInfoFor(h, a.id)
            const state = harnessState(info, quotaFor(quotas, h.id, a.id))
            return (
              <div key={a.id} className="flex items-center gap-2.5 border-b border-line-soft py-1.5 pr-1.5 pl-3 text-[13px] last:border-0">
                <HarnessStateDot state={state} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="flex items-center gap-2">
                    <span className="truncate font-medium">{a.label}</span>
                    {a.isDefault && (
                      <Pill bg="var(--c-raised2)" fg="var(--c-text2)">
                        {t('Default')}
                      </Pill>
                    )}
                  </span>
                  <span className="selectable truncate text-xs text-muted">{accountSub(a) || harnessStateLabel(info, state)}</span>
                  {a.ownFiles.length > 0 && (
                    <span className="truncate text-xs text-warn" title={a.ownFiles.join(', ')}>
                      {t('Has its own settings: {files}', { files: a.ownFiles.join(', ') })}
                    </span>
                  )}
                </span>
                {state === 'not_logged_in' ? (
                  <Button size="sm" onClick={() => void openLogin(a)}>
                    {t('Sign in')}
                  </Button>
                ) : (
                  <span className="flex-none text-xs text-muted">{accountSub(a) ? harnessStateLabel(info, state) : ''}</span>
                )}
                <MenuButton items={() => menu(a)} label={t('Actions for {account}', { account: a.label })} placement="bottom-end" width={220} className="flex h-7 w-7 flex-none items-center justify-center rounded-lg text-muted hover:bg-hover hover:text-ink">
                  <MoreHorizontal size={15} />
                </MenuButton>
              </div>
            )
          })}
        </div>
      )}
      <button className="flex items-center gap-1.5 self-start rounded-lg py-1 text-[13px] text-muted hover:text-ink" onClick={add}>
        <Plus size={13} /> {t('Add account')}
      </button>
      {dialogs}
      {renaming && <RenameDialog harness={h.id} account={renaming} onClose={() => setRenaming(null)} />}
    </div>
  )
}

function NameDialog({ title, action, initial, hint, onSubmit, onClose }: { title: string; action: string; initial: string; hint?: string; onSubmit: (label: string) => Promise<void>; onClose: () => void }) {
  const [label, setLabel] = useState(initial)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (!label.trim() || busy) return
    setBusy(true)
    await onSubmit(label.trim())
    setBusy(false)
  }
  return (
    <Modal
      title={title}
      onClose={onClose}
      width={460}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!label.trim() || busy} onClick={() => void submit()}>
            {action}
          </Button>
        </>
      }
    >
      <form
        className="pt-1"
        onSubmit={(e) => {
          e.preventDefault()
          void submit()
        }}
      >
        <Field label={t('Name')} hint={hint}>
          <input autoFocus maxLength={40} className={inputCls} value={label} onChange={(e) => setLabel(e.target.value)} placeholder={t('e.g. Work or Private')} />
        </Field>
      </form>
    </Modal>
  )
}

function AddDialog({ harness, onAdded, onClose }: { harness: HarnessId; onAdded: (id: string) => void; onClose: () => void }) {
  return (
    <NameDialog
      title={t('Add {harness} account', { harness: HARNESS_LABELS[harness] })}
      action={t('Continue')}
      initial=""
      hint={t('Settings, skills and chats are shared with your main account. Only the login is separate.')}
      onClose={onClose}
      onSubmit={async (label) => {
        const res = await act('accounts.add', harness, label)
        if (!res) return
        if (!res.opened) toast.error(t('Terminal couldn’t be opened – the command is on the clipboard'))
        onAdded(res.id)
      }}
    />
  )
}

function RenameDialog({ harness, account, onClose }: { harness: HarnessId; account: HarnessAccountInfo; onClose: () => void }) {
  return (
    <NameDialog
      title={t('Rename account')}
      action={t('Save')}
      initial={account.label}
      onClose={onClose}
      onSubmit={async (label) => {
        if (await run('accounts.rename', harness, account.id, label)) onClose()
      }}
    />
  )
}

/** Shows the command and waits until the CLI reports the account as signed in. */
function LoginDialog({ harness, account, onOpen, onClose }: { harness: HarnessId; account: HarnessAccountInfo; onOpen: () => Promise<void>; onClose: () => void }) {
  const signedIn = account.status === 'connected' && account.loggedIn !== false
  useLoginRecheck(signedIn ? [] : [harness])
  return (
    <Modal
      title={t('Sign in “{account}”', { account: account.label })}
      onClose={onClose}
      width={540}
      footer={
        <>
          <Button variant="ghost" onClick={onOpen}>
            <TerminalSquare size={13} /> {t('Open Terminal')}
          </Button>
          <Button variant="primary" onClick={onClose}>
            {signedIn ? t('Done') : t('Close')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3 pt-1 text-[13px] leading-normal" data-testid="account-login">
        <span className="text-text2">{t('The command is on the clipboard: paste it in Terminal, press Enter and sign in in the browser with the account you want to use here.')}</span>
        <CommandLine command={account.loginCommand} />
        <span className="flex items-center gap-2 text-muted">
          {signedIn ? (
            <>
              <HarnessStateDot state="connected" /> {[t('Signed in'), accountSub(account)].filter(Boolean).join(' · ')}
            </>
          ) : (
            <>
              <Spinner size={12} /> {t('Waiting for the login …')}
            </>
          )}
        </span>
        <span className="text-xs text-muted">
          {t('If the browser is already signed in with another account, switch there first. {harness} keeps the login itself, {product} never sees it.', { harness: HARNESS_LABELS[harness], product: PRODUCT_NAME })}
        </span>
      </div>
    </Modal>
  )
}

/** Below the last limit message of a thread: other signed-in accounts of that harness, each as a button. */
export function LimitAccounts({ message, current, harness, fixed, onPick }: { message: Message; /** harness the thread uses now */ current: HarnessId; harness: HarnessInfo[] | undefined; fixed: Partial<Record<HarnessId, ThreadAccount>> | undefined; onPick: (h: HarnessId, accountId: string) => Promise<void> }) {
  const [busy, setBusy] = useState(false)
  const id = message.meta.harness as HarnessId
  // Already goes on with another account, or the project allows only one. After the fallback to another harness the way back stays.
  if (!fixed?.[id] || fixed[id].source === 'project' || (current === id && fixed[id].accountId !== message.meta.accountId)) return null
  const others = (harness?.find((h) => h.id === id)?.accounts ?? []).filter((a) => a.id !== message.meta.accountId && a.status === 'connected')
  if (!others.length) return null
  return (
    <div className="mt-2 flex flex-wrap gap-1.5" data-testid="limit-accounts">
      {others.map((a) => (
        <Button key={a.id} size="sm" disabled={busy} onClick={() => (setBusy(true), void onPick(id, a.id).finally(() => setBusy(false)))}>
          {t('Continue with “{account}”', { account: a.label })}
        </Button>
      ))}
    </div>
  )
}

/** Project settings: a fixed account per harness. Shown only for harnesses with several accounts. */
export function ProjectAccounts({ projectId }: { projectId: string }) {
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  const pins = useApi('accounts.project', [projectId], (e) => e.type === 'harness.updated' || (e.type === 'project.updated' && e.projectId === projectId))
  const list = (harness.data ?? []).filter((h) => h.accounts)
  if (!list.length || !pins.data) return null
  return (
    <div className="flex flex-col gap-2 border-b border-line-soft py-4" data-testid="project-accounts">
      <span className="text-[14px] font-medium">{t('Accounts')}</span>
      <span className="text-[13px] leading-normal text-muted">{t('With a fixed account, the coordinator and all threads of this project use only that one.')}</span>
      {list.map((h) => (
        <div key={h.id} className="flex items-center gap-3">
          <HarnessLogo harness={h.id} size={20} />
          <span className="w-[110px] flex-none text-[13px]">{h.label}</span>
          <Select
            className="min-w-0 flex-1"
            label={t('Account for {harness}', { harness: h.label })}
            value={pins.data?.[h.id] ?? ''}
            options={[{ value: '', label: t('No fixed account (default: {account})', { account: h.accounts!.find((a) => a.isDefault)?.label ?? '' }) }, ...h.accounts!.map((a) => ({ value: a.id, label: a.label, description: accountSub(a) || undefined }))]}
            onChange={(v) => void run('accounts.setProject', projectId, h.id, v || null).then((ok) => ok && pins.reload())}
          />
        </div>
      ))}
    </div>
  )
}
