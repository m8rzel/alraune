// Global permissions: level (Free / Free in the working folder / Ask), sensitive list with switches, "allowed everywhere".
// Used in Settings → Permissions and as a step of the setup. Only the UI changes these values.
import { X } from 'lucide-react'
import { PERMISSION_LEVELS, SENSITIVE_ITEMS, type GlobalPermissions, type PermissionLevel } from '@shared/api/phase2'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { Checkbox } from '../controls'
import { SimulatorPermissions } from './SimulatorPermissions'
import { WebPermissions } from './WebPermissions'
import { t } from '@shared/i18n'

/** Three cards for choosing the level. */
export function LevelPicker({ value, onPick, inherit }: { value: PermissionLevel | null; onPick: (l: PermissionLevel | null) => void; inherit?: PermissionLevel }) {
  const items: { id: PermissionLevel | null; label: string; hint: string }[] = [
    ...(inherit ? [{ id: null, label: t('Like global'), hint: t('Currently: {level}', { level: t(PERMISSION_LEVELS.find((l) => l.id === inherit)?.label ?? '') }) }] : []),
    ...PERMISSION_LEVELS.map((l) => ({ ...l, label: t(l.label), hint: t(l.hint) }))
  ]
  return (
    <div role="radiogroup" aria-label={t('Permission level')} className={cx('grid gap-2', inherit ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3')}>
      {items.map((l) => (
        <button
          key={l.id ?? 'inherit'}
          role="radio"
          aria-checked={value === l.id}
          onClick={() => value !== l.id && onPick(l.id)}
          className={cx('flex min-w-0 flex-col gap-1 rounded-xl border-2 p-3 text-left', value === l.id ? 'border-accent bg-hover' : 'border-line2 hover:border-line3')}
        >
          <span className="text-[13.5px] font-medium break-words">{l.label}</span>
          {l.id === 'workspace' && <span className="-mt-0.5 text-[11px] text-accent">{t('recommended')}</span>}
          <span className="text-[12px] leading-snug text-muted">{l.hint}</span>
        </button>
      ))}
    </div>
  )
}

/** Sensitive list: each entry can be turned off individually. */
function SensitiveList({ g, onSave, disabled }: { g: GlobalPermissions; onSave: (patch: Partial<GlobalPermissions>) => void; disabled: boolean }) {
  return (
    <div className={cx('flex flex-col', disabled && 'opacity-55')}>
      {SENSITIVE_ITEMS.map((x) => (
        <label key={x.id} className="flex cursor-pointer items-start gap-2.5 border-b border-line-soft py-2 last:border-0">
          <Checkbox className="mt-[3px]" checked={g.sensitive[x.id]} disabled={disabled} onChange={(v) => onSave({ sensitive: { ...g.sensitive, [x.id]: v } })} />
          <span className="flex min-w-0 flex-col">
            <span className="text-[13.5px]">{t(x.label)}</span>
            <span className="text-[12px] text-muted">{t(x.hint)}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

/** List "allowed everywhere" (from "Always allow everywhere" on permission cards), with removal. */
function GlobalList({ title, list, onRemove }: { title: string; list: string[]; onRemove: (v: string) => void }) {
  if (!list.length) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-medium">{title}</span>
      <div className="flex flex-wrap gap-1.5">
        {list.map((v) => (
          <span key={v} className="flex items-center gap-1 rounded-md bg-[#E3F1EA] px-2 py-[3px] font-mono text-[11.5px] text-[#2E6B4C]">
            {v}
            <button aria-label={t('Remove {name}', { name: v })} className="opacity-60 hover:opacity-100" onClick={() => onRemove(v)}>
              <X size={11} />
            </button>
          </span>
        ))}
      </div>
    </div>
  )
}

/** Settings → Permissions: websites and forms in the browser for tests, for all projects. */
export function GlobalWebPermissions() {
  const g = useApi('permissions.global.get', [], (e) => e.type === 'projects.changed')
  if (!g.data) return null
  return (
    <WebPermissions
      value={g.data}
      level={g.data.level}
      onSave={async (patch) => {
        if (await act('permissions.global.save', patch as Partial<GlobalPermissions>)) g.reload()
      }}
    />
  )
}

/** Settings → Permissions: iPhone simulators and Android emulators, for all projects. */
export function GlobalSimulatorPermissions() {
  const g = useApi('permissions.global.get', [], (e) => e.type === 'projects.changed')
  if (!g.data) return null
  return (
    <SimulatorPermissions
      value={g.data}
      level={g.data.level}
      onSave={async (patch) => {
        if (await act('permissions.global.save', patch as Partial<GlobalPermissions>)) g.reload()
      }}
    />
  )
}

/** Whole section: level, sensitive list, "allowed everywhere". compact = without lists (setup). */
export function GlobalPermissionsPanel({ compact }: { compact?: boolean }) {
  const g = useApi('permissions.global.get', [], (e) => e.type === 'projects.changed')
  const save = async (patch: Partial<GlobalPermissions>) => {
    const { updatedAt: _u, ...rest } = patch
    if (await act('permissions.global.save', rest)) g.reload()
  }
  const data = g.data
  if (!data) return g.missing ? <span className="text-xs text-muted">{t('Permissions are not available yet.')}</span> : null
  return (
    <div className="flex flex-col gap-4">
      <LevelPicker value={data.level} onPick={(l) => l && void save({ level: l })} />
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium">{t('Sensitive – asks here')}</span>
        <span className="text-[12px] text-muted">
          {data.level === 'workspace'
            ? t('Applies in “Unrestricted in the working folder”. Entries turned off run without asking.')
            : data.level === 'free'
              ? t('In “Unrestricted” everything is allowed – the list only applies again in “Unrestricted in the working folder”.')
              : t('In “Ask first” everything that is not explicitly allowed is asked anyway.')}
        </span>
        <SensitiveList g={data} disabled={data.level !== 'workspace'} onSave={(p) => void save(p)} />
      </div>
      {!compact && (
        <>
          <GlobalList title={t('Commands allowed everywhere')} list={data.autoAllow} onRemove={(v) => void save({ autoAllow: data.autoAllow.filter((x) => x !== v) })} />
          <GlobalList title={t('Folders allowed everywhere')} list={data.allowedDirs} onRemove={(v) => void save({ allowedDirs: data.allowedDirs.filter((x) => x !== v) })} />
          <GlobalList title={t('Tools allowed everywhere')} list={data.allowTools} onRemove={(v) => void save({ allowTools: data.allowTools.filter((x) => x !== v) })} />
          <span className="text-[12px] text-muted">{t('Each project can pick its own level in the context tab under “Permissions”. Chats without a project follow the global level.')}</span>
        </>
      )}
    </div>
  )
}
