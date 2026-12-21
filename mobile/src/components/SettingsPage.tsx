// Bausteine der Einstellungs-Unterseiten: Seite mit Zurück-Kopf, Mac-Umschalter, Lade-/Fehler-/Leerzustand,
// Zeile mit mehrzeiliger Beschreibung und Zeitangaben „in …“.
import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import type { Transport } from '@/api/transport'
import { Header, Screen } from '@/components/Screen'
import { Chip, Empty, Loading, Notice, Segmented, Txt } from '@/components/ui'
import { localeTag, t, tn } from '@/i18n'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useRemote, type MacConn, type MacEvent } from '@/state/remote'
import { useTheme } from '@/theme'

export function SettingsPage({ title, subtitle, children }: { title: string; subtitle?: string | null; children: ReactNode }) {
  const { c } = useTheme()
  return (
    <Screen bg={c.side} gap={16} header={<Header nav="back" onNav={() => (router.canGoBack() ? router.back() : router.replace('/settings'))} title={title} subtitle={subtitle} onNew={null} />}>
      {children}
    </Screen>
  )
}

/** Daten eines gewählten Macs; ohne Wahl der erste erreichbare. */
export function useSelectedMacData<T>(key: string, load: (tp: Transport) => Promise<T>, invalidate: (e: MacEvent) => boolean = () => false) {
  const { conns } = useRemote()
  const [chosen, setChosen] = useState<string | undefined>()
  const active = conns.find((x) => x.mac.id === chosen) ?? conns.find((x) => x.state === 'online') ?? conns[0]
  const data = useMacData<T>(active?.mac.id, key, load, invalidate)
  return { ...data, conns, macId: active?.mac.id, setMacId: setChosen }
}

/** Schalter, die am Mac schreiben: zeigt den neuen Wert sofort, schreibt über useAction und lädt danach neu. */
export function useRemoteToggles(reload: () => Promise<unknown>) {
  const act = useAction()
  const [pending, setPending] = useState<Record<string, boolean>>({})
  const value = (id: string, current: boolean) => pending[id] ?? current
  const toggle = async (id: string, next: boolean, write: () => Promise<unknown>) => {
    setPending((p) => ({ ...p, [id]: next }))
    await act(write, { errorTitle: t('Not switched') })
    await reload()
    setPending((p) => {
      const rest = { ...p }
      delete rest[id]
      return rest
    })
  }
  return { value, toggle }
}

/** Umschalter oben, nur bei mehr als einem Mac. */
export function MacSwitch({ conns, value, onChange }: { conns: MacConn[]; value: string | undefined; onChange: (id: string) => void }) {
  const { c } = useTheme()
  if (conns.length < 2) return null
  if (conns.length <= 3 && value)
    return <Segmented options={conns.map((x) => ({ id: x.mac.id, label: x.mac.name }))} value={value} onChange={onChange} />
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {conns.map((x) => (
        <Chip key={x.mac.id} variant={x.mac.id === value ? 'on' : 'default'} onPress={() => onChange(x.mac.id)} label={x.mac.name}>
          <Txt size={13} weight="medium" color={x.mac.id === value ? c.bg : c.text2}>
            {x.mac.name}
          </Txt>
        </Chip>
      ))}
    </View>
  )
}

/**
 * Lade-, Fehler- und Leerzustand. Liefert null, wenn Daten da sind (dann rendert die Seite selbst).
 * Ein Fehler bei vorhandenen Daten erscheint als Hinweis über der Liste.
 */
export function DataState({ loading, error, empty, emptyText, hasData, onRetry, offline }: { loading: boolean; error: string | null; empty: boolean; emptyText: string; hasData: boolean; onRetry: () => void; offline?: boolean }) {
  if (!hasData && loading && !error) return <Loading />
  if (error) return <Notice tone="error" text={offline ? t('Mac unreachable: {error}', { error }) : error} action={t('Retry')} onAction={onRetry} />
  if (hasData && empty) return <Empty text={emptyText} />
  return null
}

/** Zeile mit Titel, Metazeile und mehrzeiliger Beschreibung (Row aus ui.tsx kürzt auf eine Zeile). */
export function DetailRow({ first, left, title, meta, description, right, tags, onPress, label }: { first?: boolean; left?: ReactNode; title: string; meta?: string | null; description?: string | null; right?: ReactNode; tags?: ReactNode; onPress?: () => void; label?: string }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole={onPress ? 'button' : undefined}
      accessibilityLabel={label}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'flex-start', gap: 12, paddingVertical: 12, paddingHorizontal: 14, minHeight: 52, borderTopWidth: first ? 0 : 1, borderTopColor: c.line, backgroundColor: pressed && onPress ? c.hover : 'transparent' })}
    >
      {left ? <View style={{ paddingTop: 1 }}>{left}</View> : null}
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Txt weight="medium" lines={1}>
          {title}
        </Txt>
        {meta ? (
          <Txt size={12.5} color={c.muted} lines={1}>
            {meta}
          </Txt>
        ) : null}
        {description ? (
          <Txt size={13} color={c.text2} lines={3}>
            {description}
          </Txt>
        ) : null}
        {tags ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 4 }}>{tags}</View> : null}
      </View>
      {right ? <View style={{ alignSelf: 'center' }}>{right}</View> : null}
    </Pressable>
  )
}

/** „in 2 Std. 10 Min.“ bis zu einem Zeitpunkt; null bei fehlendem oder vergangenem Datum. */
export function untilText(iso: string | null | undefined): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime() - Date.now()
  if (!Number.isFinite(ms)) return null
  if (ms <= 0) return t('now')
  const min = Math.ceil(ms / 60_000)
  if (min < 60) return t('in {count} min', { count: min })
  const h = Math.floor(min / 60)
  if (h < 24) return min % 60 ? t('in {hours} h {minutes} min', { hours: h, minutes: min % 60 }) : t('in {count} h', { count: h })
  const d = Math.floor(h / 24)
  if (h % 24) return tn(d, 'in {count} day {hours} h', 'in {count} days {hours} h', { hours: h % 24 })
  return tn(d, 'in {count} day', 'in {count} days')
}

/** Uhrzeit, bei anderem Tag mit Wochentag: „14:30“ bzw. „Mo. 09:00“. */
export function clockText(iso: string): string {
  const d = new Date(iso)
  const time = d.toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })
  const sameDay = d.toDateString() === new Date().toDateString()
  return sameDay ? time : `${d.toLocaleDateString(localeTag(), { weekday: 'short' })} ${time}`
}
