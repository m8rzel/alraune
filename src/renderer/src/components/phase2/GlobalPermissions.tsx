// Globale Rechte: Stufe (Frei / Frei im Arbeitsordner / Nachfragen), Heikel-Liste mit Schaltern, „überall erlaubt“.
// Genutzt in Einstellungen → Rechte und als Schritt der Einrichtung. Nur die Oberfläche ändert diese Werte.
import { X } from 'lucide-react'
import { PERMISSION_LEVELS, SENSITIVE_ITEMS, type GlobalPermissions, type PermissionLevel } from '@shared/api/phase2'
import { act, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { Checkbox } from '../controls'

/** Drei Karten zur Wahl der Stufe. */
export function LevelPicker({ value, onPick, inherit }: { value: PermissionLevel | null; onPick: (l: PermissionLevel | null) => void; inherit?: PermissionLevel }) {
  const items: { id: PermissionLevel | null; label: string; hint: string }[] = [
    ...(inherit ? [{ id: null, label: 'Wie global', hint: `Gerade: ${PERMISSION_LEVELS.find((l) => l.id === inherit)?.label}` }] : []),
    ...PERMISSION_LEVELS
  ]
  return (
    <div role="radiogroup" aria-label="Rechte-Stufe" className={cx('grid gap-2', inherit ? 'grid-cols-2 sm:grid-cols-4' : 'grid-cols-1 sm:grid-cols-3')}>
      {items.map((l) => (
        <button
          key={l.id ?? 'inherit'}
          role="radio"
          aria-checked={value === l.id}
          onClick={() => value !== l.id && onPick(l.id)}
          className={cx('flex min-w-0 flex-col gap-1 rounded-xl border-2 p-3 text-left', value === l.id ? 'border-accent bg-hover' : 'border-line2 hover:border-line3')}
        >
          <span className="text-[13.5px] font-medium break-words">{l.label}</span>
          {l.id === 'workspace' && <span className="-mt-0.5 text-[11px] text-accent">empfohlen</span>}
          <span className="text-[12px] leading-snug text-muted">{l.hint}</span>
        </button>
      ))}
    </div>
  )
}

/** Heikel-Liste: jeder Eintrag einzeln abschaltbar. */
function SensitiveList({ g, onSave, disabled }: { g: GlobalPermissions; onSave: (patch: Partial<GlobalPermissions>) => void; disabled: boolean }) {
  return (
    <div className={cx('flex flex-col', disabled && 'opacity-55')}>
      {SENSITIVE_ITEMS.map((x) => (
        <label key={x.id} className="flex cursor-pointer items-start gap-2.5 border-b border-line-soft py-2 last:border-0">
          <Checkbox className="mt-[3px]" checked={g.sensitive[x.id]} disabled={disabled} onChange={(v) => onSave({ sensitive: { ...g.sensitive, [x.id]: v } })} />
          <span className="flex min-w-0 flex-col">
            <span className="text-[13.5px]">{x.label}</span>
            <span className="text-[12px] text-muted">{x.hint}</span>
          </span>
        </label>
      ))}
    </div>
  )
}

/** Liste „überall erlaubt“ (aus „Immer erlauben – überall“ auf Rechtekarten), mit Entfernen. */
function GlobalList({ title, list, onRemove }: { title: string; list: string[]; onRemove: (v: string) => void }) {
  if (!list.length) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-[13px] font-medium">{title}</span>
      <div className="flex flex-wrap gap-1.5">
        {list.map((v) => (
          <span key={v} className="flex items-center gap-1 rounded-md bg-[#E3F1EA] px-2 py-[3px] font-mono text-[11.5px] text-[#2E6B4C]">
            {v}
            <button aria-label={`${v} entfernen`} className="opacity-60 hover:opacity-100" onClick={() => onRemove(v)}>
              <X size={11} />
            </button>
          </span>
        ))}
      </div>
    </div>
  )
}

/** Ganzer Bereich: Stufe, Heikel-Liste, „überall erlaubt“. compact = ohne Listen (Einrichtung). */
export function GlobalPermissionsPanel({ compact }: { compact?: boolean }) {
  const g = useApi('permissions.global.get', [], (e) => e.type === 'projects.changed')
  const save = async (patch: Partial<GlobalPermissions>) => {
    const { updatedAt: _u, ...rest } = patch
    if (await act('permissions.global.save', rest)) g.reload()
  }
  const data = g.data
  if (!data) return g.missing ? <span className="text-xs text-muted">Rechte sind noch nicht verfügbar.</span> : null
  return (
    <div className="flex flex-col gap-4">
      <LevelPicker value={data.level} onPick={(l) => l && void save({ level: l })} />
      <div className="flex flex-col gap-1">
        <span className="text-[13.5px] font-medium">Heikel – hier wird nachgefragt</span>
        <span className="text-[12px] text-muted">
          {data.level === 'workspace'
            ? 'Gilt in „Frei im Arbeitsordner“. Abgeschaltete Einträge laufen ohne Nachfrage.'
            : data.level === 'free'
              ? 'In „Frei“ ist alles frei – die Liste greift erst wieder in „Frei im Arbeitsordner“.'
              : 'In „Nachfragen“ wird ohnehin alles gefragt, was nicht ausdrücklich erlaubt ist.'}
        </span>
        <SensitiveList g={data} disabled={data.level !== 'workspace'} onSave={(p) => void save(p)} />
      </div>
      {!compact && (
        <>
          <GlobalList title="Befehle überall erlaubt" list={data.autoAllow} onRemove={(v) => void save({ autoAllow: data.autoAllow.filter((x) => x !== v) })} />
          <GlobalList title="Ordner überall erlaubt" list={data.allowedDirs} onRemove={(v) => void save({ allowedDirs: data.allowedDirs.filter((x) => x !== v) })} />
          <GlobalList title="Werkzeuge überall erlaubt" list={data.allowTools} onRemove={(v) => void save({ allowTools: data.allowTools.filter((x) => x !== v) })} />
          <span className="text-[12px] text-muted">Jedes Projekt kann im Kontext-Tab unter „Rechte“ eine eigene Stufe wählen. Chats ohne Projekt folgen der globalen Stufe.</span>
        </>
      )}
    </div>
  )
}
