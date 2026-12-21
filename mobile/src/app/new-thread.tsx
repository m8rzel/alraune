// Neuer Thread (NewThread.dc.html) als Sheet: Auftrag, Projekt, Harness, Modell, Aufwand, Gerät. Start mit Face ID.
import { useState } from 'react'
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { ChevronDown, Laptop, Monitor, Smartphone, X } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, type HarnessId, type HarnessInfo, type Project, type RemoteStatus } from '@/api/contract'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Button, Chip, IconButton, Label, Notice, OptionCard, Txt } from '@/components/ui'
import { HARNESS_EFFORTS, HARNESS_ORDER, effortLabel, harnessMeta } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData, useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { fonts, useTheme } from '@/theme'
import { t, tn } from '@/i18n'

export default function NewThread() {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const params = useLocalSearchParams<{ mac?: string; project?: string }>()
  const { conns } = useRemote()
  const act = useAction()

  const [macId, setMacId] = useState<string | undefined>(params.mac ?? conns.find((x) => x.state === 'online')?.mac.id ?? conns[0]?.mac.id)
  const [projectId, setProjectId] = useState<string | undefined>(params.project)
  const [prompt, setPrompt] = useState('')
  const [harness, setHarness] = useState<HarnessId | null>(null)
  const [model, setModel] = useState<string | null>(null)
  const [effort, setEffort] = useState<string | null>(null)
  const [sheet, setSheet] = useState<'model' | 'effort' | null>(null)
  const [busy, setBusy] = useState(false)

  const status = useMacsData<RemoteStatus>('new-status', (tp) => tp.call('remote.status'), (e) => e.type === 'thread.updated')
  const projects = useMacData<Project[]>(macId, 'projects', (tp) => tp.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const harnesses = useMacData<HarnessInfo[]>(macId, 'harness', (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')

  const freeProjects = (projects.data ?? []).filter((p) => !p.archived && !p.lockedByDevice && p.id !== INBOX_PROJECT_ID)
  // Ohne gewähltes Projekt wird es ein Chat ohne Projekt, wie am Desktop
  const project = projectId ? freeProjects.find((p) => p.id === projectId) : undefined
  const usable = (harnesses.data ?? []).filter((h) => h.installed && h.status === 'connected')
  const h: HarnessInfo | undefined = usable.find((x) => x.id === harness) ?? usable[0]
  const efforts = h ? HARNESS_EFFORTS[h.id] : []
  const conn = conns.find((x) => x.mac.id === macId)

  const start = async () => {
    const text = prompt.trim()
    if (!text || !conn || !h) return
    const firstLine = text.split('\n')[0]
    const title = firstLine.length > 80 ? `${firstLine.slice(0, 77)}…` : firstLine
    setBusy(true)
    const started: { id: string | null } = { id: null }
    const ok = await act(
      async () => {
        // Nur Harness aus der Liste des Macs und schlichte Modell-/Aufwandsnamen senden
        const projectIdToUse = project?.id ?? (await conn.transport.call('inbox.ensure')).id
        const th = await conn.transport.call('threads.start', {
          projectId: projectIdToUse,
          title,
          prompt: text,
          harness: h.id,
          ...(model && h.models.includes(model) ? { model } : {}),
          ...(effort && efforts.includes(effort) ? { effort } : {}),
        })
        started.id = th?.id ?? null
      },
      { confirm: t('Start thread') }
    )
    setBusy(false)
    if (!ok) return
    if (started.id) router.replace({ pathname: '/thread/[id]', params: { id: started.id, mac: conn.mac.id } })
    else router.back()
  }

  // Ein mitgegebenes Projekt muss geladen und frei sein – sonst nie still in „Ohne Projekt“ starten
  const canStart = !!prompt.trim() && !!h && conn?.state !== 'offline' && (!projectId || !!project)

  return (
    <View style={{ flex: 1, backgroundColor: c.pop }}>
      <View style={{ width: 36, height: 5, borderRadius: 3, backgroundColor: c.line2, alignSelf: 'center', marginTop: 8 }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingTop: 6, paddingBottom: 4 }}>
        <IconButton label={t('Close')} onPress={() => router.back()} icon={<X size={22} color={c.ink} strokeWidth={1.8} />} />
        <Text accessibilityRole="header" style={{ flex: 1, textAlign: 'center', fontFamily: fonts.display, fontSize: 16, color: c.ink }}>
          {t('New thread')}
        </Text>
        <View style={{ width: 44 }} />
      </View>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 16, gap: 16 }} keyboardShouldPersistTaps="handled">
        <TextInput
          value={prompt}
          onChangeText={setPrompt}
          placeholder={t('What should the thread do?')}
          placeholderTextColor={c.muted}
          multiline
          autoFocus
          accessibilityLabel={t('Task')}
          style={{ minHeight: 84, borderWidth: 1, borderColor: c.line2, borderRadius: 16, paddingHorizontal: 14, paddingTop: 12, paddingBottom: 12, fontFamily: fonts.regular, fontSize: 15, color: c.ink, backgroundColor: c.bg, textAlignVertical: 'top' }}
        />

        <View style={{ gap: 6 }}>
          <Label>{t('Where should it run?')}</Label>
          {conns.map((cn) => {
            const st = status.results.find((r) => r.conn.mac.id === cn.mac.id)?.data
            const Icon = /book|air/i.test(cn.mac.name) ? Laptop : Monitor
            const sub =
              cn.state !== 'online'
                ? cn.state === 'connecting'
                  ? t('connecting …')
                  : t('unreachable')
                : st
                  ? [st.runningThreads ? tn(st.runningThreads, '{count} thread running', '{count} threads running') : t('free'), st.cpuPercent !== null ? t('CPU {percent} %', { percent: Math.round(st.cpuPercent) }) : null]
                      .filter(Boolean)
                      .join(' · ')
                  : null
            return (
              <OptionCard
                key={cn.mac.id}
                on={cn.mac.id === macId}
                disabled={cn.state === 'offline'}
                onPress={() => {
                  setMacId(cn.mac.id)
                  setProjectId(undefined)
                  setHarness(null)
                  setModel(null)
                  setEffort(null)
                }}
                left={<Icon size={19} color={c.ink} strokeWidth={1.8} />}
                title={cn.mac.name}
                subtitle={sub}
              />
            )
          })}
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderStyle: 'dashed', borderColor: c.line2 }}>
            <Smartphone size={19} color={c.muted} strokeWidth={1.8} />
            <Txt size={13.5} color={c.muted} style={{ flex: 1 }}>
              {t('No harness runs on the iPhone itself')}
            </Txt>
          </View>
        </View>

        <View style={{ gap: 8 }}>
          <Label>{t('Project')}</Label>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            <Chip variant={!projectId ? 'on' : 'default'} onPress={() => setProjectId(undefined)}>
              {t(INBOX_LABEL)}
            </Chip>
            {freeProjects.map((p) => (
              <Chip key={p.id} variant={p.id === project?.id ? 'on' : 'default'} onPress={() => setProjectId(p.id)}>
                {p.name}
              </Chip>
            ))}
            {projects.loading || projects.error ? (
              <Txt size={13} color={c.muted}>
                {projects.loading ? t('Loading …') : projects.error}
              </Txt>
            ) : projectId && !project ? (
              <Txt size={13} color={c.muted}>
                {t('The project is locked, archived or not on this Mac – pick another target.')}
              </Txt>
            ) : null}
          </View>
        </View>

        <View style={{ gap: 8 }}>
          <Label>Harness</Label>
          <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
            {HARNESS_ORDER.map((id) => {
              const info = harnesses.data?.find((x) => x.id === id)
              if (!info) return null
              const ok = usable.some((u) => u.id === id)
              const m = harnessMeta(id)
              return (
                <Chip
                  key={id}
                  variant={h?.id === id ? 'on' : 'default'}
                  onPress={
                    ok
                      ? () => {
                          setHarness(id)
                          setModel(null)
                          setEffort(null)
                        }
                      : undefined
                  }
                  label={ok ? m.label : info.status === 'not_installed' ? t('{harness}, not installed', { harness: m.label }) : t('{harness}, not signed in', { harness: m.label })}
                  icon={
                    <View style={{ width: 18, height: 18, borderRadius: 5, backgroundColor: m.color, alignItems: 'center', justifyContent: 'center', opacity: ok ? 1 : 0.4 }}>
                      <Text style={{ fontFamily: fonts.displayBold, fontSize: m.short.length > 1 ? 9 : 10, color: '#ffffff' }}>{m.short}</Text>
                    </View>
                  }
                >
                  <Txt size={13} weight="medium" color={h?.id === id ? c.bg : ok ? c.text2 : c.muted}>
                    {m.label}
                  </Txt>
                </Chip>
              )
            })}
          </View>
          {h ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              <SelectPill label={t('Model: {model}', { model: model ?? t('Default') })} onPress={h.models.length ? () => setSheet('model') : undefined} />
              {efforts.length ? <SelectPill label={t('Effort: {effort}', { effort: effortLabel(effort) })} onPress={() => setSheet('effort')} /> : null}
            </View>
          ) : harnesses.error ? (
            <Notice tone="error" text={harnesses.error} />
          ) : null}
        </View>
      </ScrollView>
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: insets.bottom + 12 }}>
        <Button title={t('Start thread')} onPress={() => void start()} busy={busy} disabled={!canStart} />
      </View>

      <BottomSheet visible={sheet === 'model'} onClose={() => setSheet(null)} title={t('Model')}>
        <SheetList
          items={[{ id: '', label: t('Default') }, ...(h?.models ?? []).map((m) => ({ id: m, label: m }))]}
          selected={model ?? ''}
          onSelect={(v) => {
            setModel(v || null)
            setSheet(null)
          }}
        />
      </BottomSheet>
      <BottomSheet visible={sheet === 'effort'} onClose={() => setSheet(null)} title={t('Effort')}>
        <SheetList
          items={[{ id: '', label: t('Default') }, ...efforts.map((e) => ({ id: e, label: effortLabel(e) }))]}
          selected={effort ?? ''}
          onSelect={(v) => {
            setEffort(v || null)
            setSheet(null)
          }}
        />
      </BottomSheet>
    </View>
  )
}

function SelectPill({ label, onPress }: { label: string; onPress?: () => void }) {
  const { c } = useTheme()
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{ flex: 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 36, paddingHorizontal: 12, borderRadius: 18, backgroundColor: c.raised2, opacity: onPress ? 1 : 0.5 }}
    >
      <Txt size={13} weight="medium" color={c.text2} lines={1}>
        {label}
      </Txt>
      <ChevronDown size={15} color={c.text2} strokeWidth={1.8} />
    </Pressable>
  )
}
