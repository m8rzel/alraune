// EIN Popover in der Composer-Fußzeile: Harness (mit Logo und Status) + Modell + Aufwand, z. B. „Codex · gpt-5 · Mittel“.
// Projekt-Chat: Harness, Modell und Aufwand des Koordinators – jede installierte und angemeldete Harness ist wählbar.
// Thread: Harness-Wechsel (nur diesmal / als Regel, Login-Karte bei fehlender Anmeldung), Modell, Aufwand.
// Gesperrt ist nur, was wirklich nicht geht (nicht installiert, nicht angemeldet); Einschränkungen stehen als Hinweis da.
import { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { EFFORT_LABELS, HARNESS_EFFORTS, type HarnessQuota } from '@shared/api/phase2'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { HarnessLoginCard, useLoginHints, useLoginRecheck } from '../HarnessLoginCard'
import { BrandSvg, HarnessLogo, HarnessStateDot, harnessState, harnessStateLabel, modelBrand } from '../HarnessLogo'
import { Popover } from '../Menu'
import { t } from '@shared/i18n'

export interface HarnessPickerProps {
  harness: HarnessId
  model: string | null
  effort: string | null
  list: HarnessInfo[] | undefined
  quotas: HarnessQuota[] | undefined
  /** 'direct' (Koordinator): Wahl gilt sofort, ohne „nur diesmal / als Regel“. Standard: wie im Thread. */
  harnessMode?: 'thread' | 'direct'
  /** Thread: Harness wechseln. mode null = zurück zur aktuellen bzw. direkte Wahl. */
  onHarness?: (h: HarnessId, mode: 'once' | 'rule' | null) => void
  /** Aktuelle Harness des Threads (für „zurück“ und Wechselhinweis). */
  currentHarness?: HarnessId
  onModel: (m: string | null) => void
  /** undefined = Aufwand nicht einstellbar (Grund in effortReason). */
  onEffort?: (e: string | null) => void
  effortReason?: string
  /** Kurzer Hinweis oben im Popover. */
  note?: string
  /** Eingabe für eigenes Modell anbieten. */
  allowCustomModel?: boolean
  disabled?: boolean
  /** Entfernter Arbeitsort: Harnesses, die dort nicht nutzbar sind, mit Grund (z. B. „am Ziel nicht angemeldet“). */
  unavailable?: Partial<Record<HarnessId, string>>
  /** Projekt: Harnesses, die die Organisation dort nicht erlaubt, werden gesperrt mit Hinweis angezeigt. */
  projectId?: string
  /** Entfernter Arbeitsort: Harnesses mit Warnung (z. B. Login vermutlich abgelaufen) – wählbar („Trotzdem versuchen“), nie automatisch. */
  warnings?: Partial<Record<HarnessId, string>>
}

export function HarnessPicker(p: HarnessPickerProps) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const info = p.list?.find((h) => h.id === p.harness)
  const label = [HARNESS_LABELS[p.harness], p.model ?? t('Default'), p.effort ? (EFFORT_LABELS[p.effort] ? t(EFFORT_LABELS[p.effort]) : p.effort) : null].filter(Boolean).join(' · ')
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
        <Popover anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={() => setOpen(false)} placement="top-end" ignoreRefs={[btn]} label={t('Harness, model and effort')} className="w-[330px] p-1.5">
          <PickerBody {...p} close={() => setOpen(false)} />
        </Popover>
      )}
    </>
  )
}

function PickerBody(p: HarnessPickerProps & { close: () => void }) {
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
  const ids = (p.list?.map((h) => h.id) ?? [...HARNESS_IDS]) as HarnessId[]
  // Richtlinie der Organisation („Erlaubte Harnesses“) sperrt zusätzlich zu den Gründen des Arbeitsorts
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
        // Nicht angemeldet bleibt anklickbar: es öffnet die Login-Karte mit dem Befehl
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
      <div className="mx-1.5 my-1 h-px bg-line" />
      <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{t('Model · applies from the next message')}</div>
      <div className="flex max-h-[170px] flex-col overflow-y-auto">
        <button className="flex items-center rounded-lg px-2.5 py-[6px] text-left text-[14px] hover:bg-hover" onClick={() => p.onModel(null)}>
          <span className="flex-1">{t('CLI default')}</span>
          {!p.model && <Check size={15} />}
        </button>
        {models.map((m) => (
          <button key={m} className="flex items-center gap-2 rounded-lg px-2.5 py-[6px] text-left font-mono text-[12.5px] hover:bg-hover" onClick={() => p.onModel(m)}>
            {modelBrand(m, p.harness) ? <BrandSvg id={modelBrand(m, p.harness)!} size={13} /> : <span className="w-[13px] flex-none" />}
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
        // Bis vier Stufen in einer Reihe, sonst umbrechend zu je drei (die letzte Reihe füllt die Breite) – nie Umbruch im Wort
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
