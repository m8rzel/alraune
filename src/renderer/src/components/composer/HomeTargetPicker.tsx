// Startseite: wohin die Nachricht geht – Koordinator des Projekts, automatisch (Routing) oder eine feste Harness
// (mit Logo und Anmeldestatus), dazu optional das Modell. Funktioniert auch ganz ohne Projekt.
import { useRef, useState } from 'react'
import { Check, ChevronDown, Sparkles, Waypoints } from 'lucide-react'
import type { HarnessQuota } from '@shared/api/phase2'
import type { HarnessId, HarnessInfo } from '@shared/types'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { harnessPickability } from '@shared/harness-pick'
import { cx } from '../../lib/format'
import { BrandSvg, HarnessLogo, HarnessStateDot, harnessState, harnessStateLabel, modelBrand } from '../HarnessLogo'
import { Popover } from '../Menu'
import { t } from '@shared/i18n'

export type HomeTarget = 'coordinator' | 'auto' | HarnessId

export function homeTargetLabel(target: HomeTarget): string {
  return target === 'coordinator' ? t('Coordinator') : target === 'auto' ? t('Automatic') : HARNESS_LABELS[target]
}

/** Nicht wählbar: nur nicht installiert oder nicht angemeldet – mit Grund und Hinweis. Limit und Erkennungsfehler bleiben wählbar. */
export function harnessBlocked(info: HarnessInfo | undefined, quota: HarnessQuota | undefined): string | null {
  if (!info) return null
  const pick = harnessPickability(info.id, info, { limited: harnessState(info, quota) === 'limited' })
  return pick.pickable ? null : `${pick.reason}. ${pick.hint ?? ''}`.trim()
}

export function HomeTargetPicker(p: {
  target: HomeTarget
  model: string | null
  /** Mit Projekt gibt es den Eintrag „Koordinator“. */
  withCoordinator: boolean
  /** Harness, mit der der Koordinator des Projekts läuft (frei wählbar im Projekt-Chat). */
  coordinatorHarness?: HarnessId | null
  list: HarnessInfo[] | undefined
  quotas: HarnessQuota[] | undefined
  onTarget: (t: HomeTarget) => void
  onModel: (m: string | null) => void
}) {
  const btn = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const harness: HarnessId | null = p.target === 'coordinator' ? (p.coordinatorHarness ?? null) : p.target === 'auto' ? null : p.target
  const label = [homeTargetLabel(p.target), harness && p.target !== 'coordinator' ? (p.model ?? t('Default')) : null].filter(Boolean).join(' · ')
  const ids = (p.list?.map((h) => h.id) ?? [...HARNESS_IDS]) as HarnessId[]
  const info = harness ? p.list?.find((h) => h.id === harness) : undefined
  const models = harness && p.target !== 'coordinator' ? [...new Set([...(info?.models ?? []), ...(p.model ? [p.model] : [])])] : []

  const row = (key: string, selected: boolean, icon: React.ReactNode, title: string, sub: React.ReactNode, onPick: () => void, blocked?: string | null) => (
    <button
      key={key}
      title={blocked ?? undefined}
      disabled={!!blocked}
      aria-pressed={selected}
      onClick={onPick}
      className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left disabled:cursor-not-allowed disabled:opacity-45', !blocked && 'hover:bg-hover')}
    >
      {icon}
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="truncate text-[14px]">{title}</span>
        <span className="flex items-center gap-1.5 truncate text-xs text-muted">{sub}</span>
      </span>
      {selected && <Check size={15} className="flex-none" />}
    </button>
  )

  return (
    <>
      <button
        ref={btn}
        aria-label={t('Message target: {label}', { label })}
        title={t('Coordinator, automatic or a fixed harness')}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className={cx('flex h-8 min-w-0 items-center gap-1.5 rounded-lg px-2 text-[13px] text-text2 hover:bg-hover hover:text-ink', open && 'bg-hover text-ink')}
      >
        {harness ? <HarnessLogo harness={harness} size={18} /> : <Waypoints size={16} className="flex-none text-accent" />}
        <span className="label-mono min-w-0 truncate">{label}</span>
        <ChevronDown size={13} className="flex-none text-muted" />
      </button>
      {open && btn.current && (
        <Popover anchor={{ rect: btn.current.getBoundingClientRect() }} onClose={() => setOpen(false)} placement="top-end" ignoreRefs={[btn]} label={t('Message target')} className="w-[360px] p-1.5">
          <div className="flex flex-col">
            {p.withCoordinator &&
              row(
                'coordinator',
                p.target === 'coordinator',
                <Sparkles size={20} className="mx-px flex-none text-accent" />,
                t('Project coordinator'),
                p.coordinatorHarness ? t('Distributes tasks · runs on {harness}', { harness: HARNESS_LABELS[p.coordinatorHarness] }) : t('Plans and distributes tasks to threads'),
                () => {
                  p.onTarget('coordinator')
                  setOpen(false)
                }
              )}
            {row(
              'auto',
              p.target === 'auto',
              <Waypoints size={20} className="mx-px flex-none text-accent" />,
              t('Automatic'),
              t('Routing picks the right harness'),
              () => {
                p.onTarget('auto')
                setOpen(false)
              }
            )}
            <div className="px-2.5 pt-2 pb-1 text-xs text-muted">{t('Fixed harness')}</div>
            {ids.map((id) => {
              const hi = p.list?.find((h) => h.id === id)
              const q = p.quotas?.find((x) => x.harness === id)
              const st = harnessState(hi, q)
              return row(
                id,
                p.target === id,
                <HarnessLogo harness={id} size={22} />,
                HARNESS_LABELS[id],
                <>
                  {hi && <HarnessStateDot state={st} />}
                  {hi ? harnessStateLabel(hi, st) : t('Status unknown')}
                  {hi?.plan && st === 'connected' ? ` · ${hi.plan}` : ''}
                </>,
                () => {
                  p.onTarget(id)
                  p.onModel(null)
                },
                harnessBlocked(hi, q)
              )
            })}
            {models.length > 0 && (
              <>
                <div className="mx-1.5 my-1 h-px bg-line" />
                <div className="px-2.5 pt-1 pb-1 text-xs text-muted">{t('Model')}</div>
                <div className="flex max-h-[170px] flex-col overflow-y-auto">
                  <button className="flex items-center rounded-lg px-2.5 py-[6px] text-left text-[14px] hover:bg-hover" onClick={() => p.onModel(null)}>
                    <span className="flex-1">{t('CLI default')}</span>
                    {!p.model && <Check size={15} />}
                  </button>
                  {models.map((m) => (
                    <button key={m} className="flex items-center gap-2 rounded-lg px-2.5 py-[6px] text-left font-mono text-[12.5px] hover:bg-hover" onClick={() => p.onModel(m)}>
                      {modelBrand(m, harness) ? <BrandSvg id={modelBrand(m, harness)!} size={13} /> : <span className="w-[13px] flex-none" />}
                      <span className="min-w-0 flex-1 truncate">{m}</span>
                      {m === p.model && <Check size={15} />}
                    </button>
                  ))}
                </div>
              </>
            )}
          </div>
        </Popover>
      )}
    </>
  )
}
