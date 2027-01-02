// ONE popover in the composer footer: harness (with logo and status) + model + effort, e.g. "Codex · gpt-5 · Medium".
// Project chat: harness, model and effort of the coordinator – any installed and signed-in harness can be chosen.
// Thread: harness switch (just this once / as a rule, login card when not signed in), model, effort.
// Only what really doesn't work is locked (not installed, not signed in); restrictions are shown as a hint.
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { EFFORT_LABELS, HARNESS_EFFORTS, type HarnessQuota } from '@shared/api/phase2'
import { supportsAccounts, type HarnessAccountInfo } from '@shared/api/harness-accounts'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { accountClick, harnessInfoFor, harnessPickability, quotaFor } from '@shared/harness-pick'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { accountSub, useAccountLogin } from '../HarnessAccounts'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from '../HarnessLoginCard'
import { HarnessLogo, HarnessStateDot, harnessState, harnessStateLabel, ModelMark } from '../HarnessLogo'
import { Popover } from '../Menu'
import { t } from '@shared/i18n'

export interface HarnessPickerProps {
  harness: HarnessId
  model: string | null
  effort: string | null
  list: HarnessInfo[] | undefined
  quotas: HarnessQuota[] | undefined
  /** 'direct' (coordinator): the choice applies at once, without "just this once / as a rule". Default: as in the thread. */
  harnessMode?: 'thread' | 'direct'
  /** Thread: switch harness. mode null = back to the current one or direct choice. */
  onHarness?: (h: HarnessId, mode: 'once' | 'rule' | null) => void
  /** Current harness of the thread (for "back" and the switch hint). */
  currentHarness?: HarnessId
  onModel: (m: string | null) => void
  /** undefined = effort cannot be set (reason in effortReason). */
  onEffort?: (e: string | null) => void
  effortReason?: string
  /** Short hint at the top of the popover. */
  note?: string
  /** Offer an input for a custom model. */
  allowCustomModel?: boolean
  disabled?: boolean
  /** Remote workplace: harnesses that cannot be used there, with reason (e.g. "not signed in on the target"). */
  unavailable?: Partial<Record<HarnessId, string>>
  /** Project: harnesses the organization does not allow there are shown locked with a hint. */
  projectId?: string
  /** Remote workplace: harnesses with a warning (e.g. login probably expired) – selectable ("Try anyway"), never automatic. */
  warnings?: Partial<Record<HarnessId, string>>
  /** Several accounts: the one in use (missing = default account) and how to change it; list and quotas are already the ones of that account. */
  accountId?: string
  /** missing = only the one in use is shown, not changeable here (see accountNote) */
  onAccount?: (accountId: string) => void
  /** An account is fixed: back to following the default account. */
  onDefaultAccount?: () => void
  accountNote?: string
  /** The accounts are on this other computer: switching works from here, signing in only there */
  accountDevice?: string
  /** Why the accounts of that computer can't be read right now */
  accountError?: string | null
}

export function HarnessPicker(p: HarnessPickerProps) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const info = p.list?.find((h) => h.id === p.harness)
  const account = info?.accounts?.find((a) => (p.accountId ? a.id === p.accountId : a.isDefault))
  // The dialogs live here: the popover closes when one opens
  const { openLogin, add, dialogs } = useAccountLogin(p.harness, info?.accounts ?? [])
  const label = [HARNESS_LABELS[p.harness], account?.label, p.model ?? t('Default'), p.effort ? (EFFORT_LABELS[p.effort] ? t(EFFORT_LABELS[p.effort]) : p.effort) : null].filter(Boolean).join(' · ')
  return (
    <>
      <button
        ref={btn}
        aria-label={t('Harness, model and effort: {label}', { label })}
        title={t('Harness, model and effort')}
        aria-haspopup="dialog"
        aria-expanded={open}
        disabled={p.disabled}
        onClick={() => setOpen((v) => !v)}
        className={cx('flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-text2 hover:bg-hover hover:text-ink disabled:opacity-50', open && 'bg-hover text-ink')}
      >
        <HarnessLogo harness={p.harness} size={18} />
        <span className="label-mono min-w-0 truncate">{label}</span>
        {info && harnessState(info, p.quotas?.find((q) => q.harness === p.harness)) !== 'connected' && <HarnessStateDot state={harnessState(info, p.quotas?.find((q) => q.harness === p.harness))} />}
        <ChevronDown size={13} className="flex-none text-muted" />
      </button>
      {open && btn.current && (
        <Popover anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={() => setOpen(false)} placement="top-end" ignoreRefs={[btn]} label={t('Harness, model and effort')} className="max-h-[calc(100vh-16px)] w-[330px] overflow-y-auto p-1.5">
          <PickerBody
            {...p}
            onLogin={(a) => {
              setOpen(false)
              void openLogin(a)
            }}
            onAddAccount={() => {
              setOpen(false)
              add()
            }}
          />
        </Popover>
      )}
      {dialogs}
    </>
  )
}

function PickerBody(p: HarnessPickerProps & { onLogin: (a: HarnessAccountInfo) => void; onAddAccount: () => void }) {
  const [ask, setAsk] = useState<HarnessId | null>(null)
  const [login, setLogin] = useState<HarnessId | null>(null)
  const [custom, setCustom] = useState('')
  const loginHints = useLoginHints()
  const loginHint = login ? (loginHints.data ?? []).find((x) => x.harness === login) : undefined
  useLoginRecheck(loginHint ? [loginHint.harness] : [])
  useEffect(() => {
    if (login && loginHints.data && !loginHint && p.list?.find((x) => x.id === login)?.status === 'connected') {
      if (p.harnessMode === 'direct') p.onHarness?.(login, null)
      else setAsk(login)
      setLogin(null)
    }
  }, [login, loginHint, loginHints.data, p.list, p.harnessMode, p.onHarness])

  const info = p.list?.find((h) => h.id === p.harness)
  const models = [...new Set([...(info?.models ?? []), ...(p.model ? [p.model] : [])])]
  const efforts = HARNESS_EFFORTS[p.harness] ?? []
  const accounts = info?.accounts ?? []
  const accountId = p.accountId ?? accounts.find((a) => a.isDefault)?.id
  const ids = (p.list?.map((h) => h.id) ?? [...HARNESS_IDS]) as HarnessId[]
  // The organization's policy ("Allowed harnesses") locks in addition to the workplace's reasons
  const policy = useApi('share.blockedHarnesses', p.projectId ? [p.projectId] : null, (e) => e.type === 'share.updated' || e.type === 'sync.updated')
  const unavailable: Partial<Record<HarnessId, string>> = { ...p.unavailable, ...(policy.data ?? {}) }

  if (loginHint)
    return (
      <div className="flex flex-col gap-2 p-1">
        <HarnessLoginCard hint={loginHint} compact className="border-0" />
        <button className="self-end px-1 text-xs text-muted hover:text-ink" onClick={() => setLogin(null)}>
          {t('Back')}
        </button>
      </div>
    )
  if (ask)
    return (
      <div className="flex flex-col gap-1.5 p-1.5">
        <span className="flex items-center gap-2 px-1 pb-1 text-[13px] text-muted">
          <HarnessLogo harness={ask} size={18} />
          {t('Switch to {harness} – how to remember?', { harness: HARNESS_LABELS[ask] })}
        </span>
        <button
          className="flex items-center gap-2 rounded-lg bg-hover px-2.5 py-2 text-left text-[13px] font-medium hover:bg-active"
          onClick={() => {
            p.onHarness?.(ask, 'once')
            setAsk(null)
          }}
        >
          {t('Just this once')}<span className="ml-auto font-normal text-muted">{t('counts as a signal')}</span>
        </button>
        <button
          className="flex items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium hover:bg-hover"
          onClick={() => {
            p.onHarness?.(ask, 'rule')
            setAsk(null)
          }}
        >
          {t('Remember as a rule')}<span className="ml-auto font-normal text-muted">{t('for this kind of task')}</span>
        </button>
        <button className="self-end px-1 text-xs text-muted hover:text-ink" onClick={() => setAsk(null)}>
          {t('Cancel')}
        </button>
      </div>
    )

  return (
    <div className="flex flex-col">
      {p.note && <div className="px-2.5 pt-1.5 pb-1 text-xs leading-snug text-muted">{p.note}</div>}
      <div className="px-2.5 pt-1.5 pb-1 text-xs text-muted">Harness</div>
      {ids.map((id) => {
        const hi = p.list?.find((h) => h.id === id)
        const q = p.quotas?.find((x) => x.harness === id)
        const st = harnessState(hi, q)
        const selected = id === p.harness
        const pick = harnessPickability(id, hi, { limited: st === 'limited' })
        const away = unavailable[id] ?? (p.warnings?.[id] ? t('{warning} · try anyway', { warning: p.warnings[id] }) : undefined) ?? (pick.pickable && st !== 'limited' ? (pick.warning ?? undefined) : undefined)
        // Not signed in stays clickable: it opens the login card with the command
        const reason = unavailable[id] ? unavailable[id] : st === 'not_installed' ? `${pick.reason ?? t('Not installed')}. ${pick.hint ?? ''}`.trim() : undefined
        const disabled = !!reason && !(id === p.currentHarness)
        return (
          <button
            key={id}
            title={reason}
            disabled={disabled}
            aria-pressed={selected}
            onClick={() => {
              if (selected) return
              if (st === 'not_logged_in') setLogin(id)
              else if (id === p.currentHarness || p.harnessMode === 'direct') p.onHarness?.(id, null)
              else setAsk(id)
            }}
            className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left disabled:cursor-not-allowed disabled:opacity-45', !disabled && 'hover:bg-hover')}
          >
            <HarnessLogo harness={id} size={22} />
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="label-mono truncate text-[14px]">{HARNESS_LABELS[id]}</span>
              <span className="flex items-center gap-1.5 truncate text-xs text-muted">
                {away ? (
                  <span className="truncate">{away}</span>
                ) : (
                  <>
                    {hi && <HarnessStateDot state={st} />}
                    {hi ? harnessStateLabel(hi, st) : t('Status unknown')}
                    {hi?.plan && st === 'connected' ? ` · ${hi.plan}` : ''}
                  </>
                )}
              </span>
            </span>
            {selected && <Check size={15} className="flex-none" />}
          </button>
        )
      })}
      {accounts.length > 0 && (
        <>
          <div className="mx-1.5 my-1 h-px bg-line" />
          <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{p.onAccount ? t('Account · applies from the next message') : t('Account')}</div>
          {accounts
            .filter((a) => p.onAccount || a.id === accountId)
            .map((a) => {
              const hi = harnessInfoFor(info!, a.id)
              const st = harnessState(hi, quotaFor(p.quotas, p.harness, a.id))
              const click = accountClick(a, accountId)
              const loginThere = click === 'login' && !!p.accountDevice
              const sub = [st === 'connected' ? null : harnessStateLabel(hi, st), accountSub(a)].filter(Boolean).join(' · ')
              return (
                <button
                  key={a.id}
                  aria-pressed={a.id === accountId}
                  disabled={!p.onAccount || loginThere}
                  title={sub || undefined}
                  onClick={() => (click === 'login' ? p.onLogin(a) : click === 'switch' && p.onAccount?.(a.id))}
                  className={cx('flex items-center gap-2 rounded-lg px-2.5 py-[6px] text-left text-[14px]', p.onAccount && !loginThere && 'hover:bg-hover')}
                >
                  <HarnessStateDot state={st} />
                  <span className="truncate">{a.label}</span>
                  <span className="min-w-0 flex-1 truncate text-xs text-muted">{sub}</span>
                  {p.onAccount && click === 'login' && !loginThere && <span className="flex-none text-xs font-medium">{t('Sign in')}</span>}
                  {a.id === accountId && <Check size={15} className="flex-none" />}
                </button>
              )
            })}
          {p.onDefaultAccount && (
            <button className="rounded-lg px-2.5 py-[6px] text-left text-[13px] text-text2 hover:bg-hover hover:text-ink" onClick={p.onDefaultAccount}>
              {t('Back to the default account ({account})', { account: accounts.find((a) => a.isDefault)?.label ?? '' })}
            </button>
          )}
          {p.accountDevice && accounts.some((a) => a.status === 'not_logged_in') && (
            <div className="px-2.5 pb-1 text-xs leading-snug text-muted">{t('Sign in to signed-out accounts on {device} itself.', { device: p.accountDevice })}</div>
          )}
          {p.accountNote && <div className="px-2.5 pb-1 text-xs leading-snug text-muted">{p.accountNote}</div>}
        </>
      )}
      {p.accountError && <div className="px-2.5 pt-1 pb-1 text-xs leading-snug text-warn">{p.accountError}</div>}
      {!accounts.length && p.onAccount && !p.accountDevice && info?.installed && supportsAccounts(p.harness) && (
        <>
          <div className="mx-1.5 my-1 h-px bg-line" />
          <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{t('Accounts')}</div>
          <button className="flex items-center gap-2 rounded-lg px-2.5 py-[6px] text-left text-[14px] hover:bg-hover" onClick={p.onAddAccount}>
            <Plus size={14} className="flex-none text-muted" /> {t('Add another account')}
          </button>
        </>
      )}
      <div className="mx-1.5 my-1 h-px bg-line" />
      <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{t('Model · applies from the next message')}</div>
      <div className="flex max-h-[170px] flex-col overflow-y-auto">
        <button className="flex items-center rounded-lg px-2.5 py-[6px] text-left text-[14px] hover:bg-hover" onClick={() => p.onModel(null)}>
          <span className="flex-1">{t('CLI default')}</span>
          {!p.model && <Check size={15} />}
        </button>
        {models.map((m) => (
          <button key={m} className="flex items-center gap-2 rounded-lg px-2.5 py-[6px] text-left font-mono text-[12.5px] hover:bg-hover" onClick={() => p.onModel(m)}>
            <ModelMark model={m} harness={p.harness} />
            <span className="min-w-0 flex-1 truncate">{m}</span>
            {m === p.model && <Check size={15} />}
          </button>
        ))}
      </div>
      {p.allowCustomModel && (
        <form
          className="flex gap-1.5 px-1.5 pt-1 pb-1"
          onSubmit={(e) => {
            e.preventDefault()
            if (custom.trim()) {
              p.onModel(custom.trim())
              setCustom('')
            }
          }}
        >
          <input aria-label={t('Other model')} value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('Enter another model')} className="h-[28px] min-w-0 flex-1 rounded-lg border border-line2 bg-surface px-2 text-[12.5px] outline-none placeholder:text-faint focus:border-line3" />
          <button type="submit" className="h-[28px] flex-none rounded-lg border border-line3 px-2.5 text-[12.5px] hover:bg-hover">
            {t('Set')}
          </button>
        </form>
      )}
      <div className="mx-1.5 my-1 h-px bg-line" />
      <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{t('Effort')}</div>
      {p.onEffort && efforts.length ? (
        // Up to four levels in one row, otherwise wrapping to three each (the last row fills the width) – never a break inside a word
        <div className={cx('mx-1.5 mb-1 flex gap-0.5 rounded-lg bg-hover p-0.5', efforts.length + 1 > 4 && 'flex-wrap')}>
          {[null, ...efforts].map((e) => (
            <button
              key={e ?? 'default'}
              aria-pressed={p.effort === e}
              onClick={() => p.onEffort?.(e)}
              className={cx('h-[26px] flex-1 rounded-md px-2 text-xs whitespace-nowrap', efforts.length + 1 > 4 && 'basis-[calc(33.333%-2px)]', p.effort === e ? 'bg-surface font-medium text-ink shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-muted hover:text-ink')}
            >
              {e ? (EFFORT_LABELS[e] ? t(EFFORT_LABELS[e]) : e) : t('Default')}
            </button>
          ))}
        </div>
      ) : (
        <div className="px-2.5 pb-2 text-xs text-faint" title={p.effortReason}>
          {p.effortReason ?? t('{harness} has no effort option.', { harness: HARNESS_LABELS[p.harness] })}
        </div>
      )}
    </div>
  )
}
