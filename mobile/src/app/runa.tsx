// Runa above all projects of a Mac: what she has to say, the figure with one leaf per project, what needs you, and the
// input field to her. Opened from the sidebar. Tasks are given in /runa-task, the heartbeat has its own page.
import { useState } from 'react'
import { Alert, Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { ChevronRight, HeartPulse, Plus } from 'lucide-react-native'
import type { RunaMandate } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { engineLong, engineShort } from '@/components/EngineSheet'
import { ProjectIcon } from '@/components/ProjectIcon'
import { LeafIcon, runaError, runaNews, type RunaData } from '@/components/runa/parts'
import { runaEngine, RunaEngineSheet } from '@/components/runa/RunaEngine'
import { RunaFigure } from '@/components/runa/RunaFigure'
import { MacSwitch } from '@/components/SettingsPage'
import { FloatPill, Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Button, Display, Label, Loading, Notice, Txt } from '@/components/ui'
import { localeTag, t } from '@/i18n'
import { afterSheet } from '@/lib/afterSheet'
import { diary, isToday, mandateState, moodOf, speech } from '@/lib/runa'
import { useAction } from '@/lib/useAction'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

export default function Runa() {
  const { c } = useTheme()
  const { conns } = useRemote()
  const { settings } = useSettings()
  const act = useAction()
  const [chosen, setChosen] = useState<string | undefined>()
  const [picked, setPicked] = useState<string | null>(null)
  const [engineSheet, setEngineSheet] = useState(false)
  const all = useMacsData<RunaData>(
    'runa',
    (tp) =>
      Promise.all([tp.call('runa.overview'), tp.call('projects.list')]).then(
        ([o, projects]) => ({ o, projects }),
        (err: unknown) => Promise.reject(runaError(err))
      ),
    runaNews
  )
  // Without a choice the Mac where she needs the user, then one where she has a task, then the first that answers
  const byNeed = (f: (m: RunaMandate) => boolean) => all.results.find((r) => r.data?.o.mandates.some(f))
  const at = all.results.find((r) => r.conn.mac.id === chosen) ?? byNeed((m) => m.status === 'waiting') ?? byNeed(() => true) ?? all.results.find((r) => r.data) ?? all.results.find((r) => r.conn.state !== 'offline') ?? all.results[0]
  const macId = at?.conn.mac.id
  const tp = at?.conn.transport
  const o = at?.data?.o
  const colorOf = (id: string) => at?.data?.projects.find((p) => p.id === id)?.color
  const nameOf = (id: string | null) => at?.data?.projects.find((p) => p.id === id)?.name ?? ''
  const engine = runaEngine(o?.settings)
  const mandates = (o?.mandates ?? []).filter((m) => nameOf(m.projectId))
  const waiting = mandates.filter((m) => m.status === 'waiting')
  const talking = !!o?.busy.includes('*')
  const isBusy = (m: RunaMandate) => !!o?.busy.includes(m.projectId)
  const leaves = mandates.slice(0, 7).map((m) => mandateState(m, isBusy(m)).leaf)
  const said = o ? speech(o, waiting.map((m) => nameOf(m.projectId)), settings.userName) : null
  const menu = mandates.find((m) => m.projectId === picked)

  const openChat = (id: string) => router.push({ pathname: '/project/[id]', params: { id, mac: macId ?? '' } })
  const task = (project?: string) => router.push({ pathname: '/runa-task', params: { mac: macId ?? '', ...(project ? { project } : {}) } })
  const setActive = (id: string, active: boolean) => tp && void act(() => tp.call('runa.mandate.setActive', id, active))
  const end = (id: string) =>
    Alert.alert(t('End the task?'), t('Runa no longer looks after “{name}” on her own. You can still call her in.', { name: nameOf(id) }), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('End the task'), style: 'destructive', onPress: () => tp && void act(() => tp.call('runa.mandate.end', id)) },
    ])

  return (
    <Screen
      bg={c.runa}
      gap={0}
      fill
      header={
        <Header
          nav="back"
          title="Runa"
          subtitle={conns.length > 1 ? at?.conn.mac.name : null}
          right={
            o ? (
              <FloatPill
                items={[
                  { icon: <HeartPulse size={19} color={c.ink} strokeWidth={1.9} />, label: t('Heartbeat'), onPress: () => router.push({ pathname: '/runa-heartbeat', params: { mac: macId ?? '' } }) },
                  { icon: <Plus size={20} color={c.ink} strokeWidth={1.9} />, label: t('Give a new task'), onPress: () => task() },
                ]}
              />
            ) : undefined
          }
        />
      }
      footer={
        o && tp ? (
          <Composer
            onPlus={null}
            engine={{ harness: engine.harness, label: engineShort(engine, t('Automatic')), full: engineLong(engine, t('Automatic')), onPress: () => setEngineSheet(true) }}
            placeholder={t('Tell Runa what to take care of')}
            draftKey={`${macId}:runa`}
            busy={talking}
            onSend={async (text) => {
              if (talking) {
                Alert.alert('Runa', t('Runa is still answering'))
                return false
              }
              return act(() => tp.call('runa.tell', text))
            }}
          />
        ) : undefined
      }
    >
      {said ? (
        <View style={{ gap: 6, paddingTop: 4, paddingHorizontal: 6, minHeight: 92, justifyContent: 'center' }} accessibilityLiveRegion="polite">
          {said.question ? (
            <Txt size={13} color={c.muted} lines={2} style={{ textAlign: 'center' }}>
              {t('You: {text}', { text: said.question })}
            </Txt>
          ) : null}
          <Display size={24} weight="semibold" style={{ textAlign: 'center', lineHeight: 30, letterSpacing: -0.3 }}>
            {said.head}
          </Display>
        </View>
      ) : null}
      <RunaFigure style={{ height: 290, marginHorizontal: -18 }} mood={o ? (talking ? 'think' : moodOf(o)) : 'sleep'} leaves={leaves.length ? leaves : ['calm', 'calm', 'calm']} cy={0.45} zoom={0.9} />

      <View style={{ flexGrow: 1, marginHorizontal: -18, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 18, gap: 18, borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: c.bg }}>
        <MacSwitch conns={conns} value={macId} onChange={setChosen} />
        {!o && at?.error ? <Notice tone="error" text={at.error} action={t('Retry')} onAction={() => void all.reload()} /> : null}
        {!o && !at?.error ? <Loading /> : null}
        {said?.text ? (
          <Txt size={15} color={c.text2} style={{ lineHeight: 22 }} selectable>
            {said.text}
          </Txt>
        ) : null}

        {waiting.map((m) => (
          <View key={m.projectId} style={{ gap: 12, padding: 16, borderRadius: 18, borderWidth: 1, borderColor: c.warnLine, backgroundColor: c.warnBg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ProjectIcon macId={macId} id={m.projectId} name={nameOf(m.projectId)} color={colorOf(m.projectId)} size={22} />
              <LeafIcon leaf="wait" size={16} />
              <Txt size={12.5} weight="semibold" color={c.warn}>
                {t('Needs you')}
              </Txt>
            </View>
            <Txt size={15} style={{ lineHeight: 21 }}>
              <Txt size={15} weight="semibold">
                {nameOf(m.projectId)}
              </Txt>
              {`: ${diary(m.note).head}`}
            </Txt>
            <View style={{ gap: 8 }}>
              <Button title={t('Answer in the chat')} onPress={() => openChat(m.projectId)} />
              <Button title={t('Go on without me')} variant="sec" onPress={() => setActive(m.projectId, true)} />
            </View>
          </View>
        ))}

        {o ? (
          <View>
            <Label style={{ paddingBottom: 6 }}>{t('One leaf per project')}</Label>
            {mandates.map((m, i) => {
              const st = mandateState(m, isBusy(m))
              return (
                <Pressable
                  key={m.projectId}
                  onPress={() => router.push({ pathname: '/runa-project', params: { mac: macId ?? '', id: m.projectId } })}
                  onLongPress={() => setPicked(m.projectId)}
                  accessibilityRole="button"
                  accessibilityLabel={`${nameOf(m.projectId)}, ${st.label}`}
                  accessibilityHint={t('Long press for more options')}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingVertical: 10, borderTopWidth: i ? 1 : 0, borderTopColor: c.line, opacity: pressed ? 0.6 : 1 })}
                >
                  <ProjectIcon macId={macId} id={m.projectId} name={nameOf(m.projectId)} color={colorOf(m.projectId)} size={32} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8 }}>
                      <Txt size={15.5} weight="semibold" lines={1} style={{ flex: 1 }}>
                        {nameOf(m.projectId)}
                      </Txt>
                      <LeafIcon leaf={st.leaf} size={14} />
                      <Txt size={13} color={c.muted}>
                        {st.label}
                      </Txt>
                    </View>
                    <Txt size={13.5} color={c.text2} lines={2}>
                      {m.goal}
                    </Txt>
                  </View>
                  <ChevronRight size={17} color={c.muted} strokeWidth={1.8} />
                </Pressable>
              )
            })}
            {mandates.length ? null : (
              <Txt size={14} color={c.text2} style={{ lineHeight: 20, paddingBottom: 12 }}>
                {t('She has no task yet. In every project you can also just call her in, with “@Runa” in the chat or her button at the top.')}
              </Txt>
            )}
            <Button title={t('Give a new task')} variant="ghost" icon={<Plus size={17} color={c.ink} strokeWidth={1.8} />} onPress={() => task()} style={{ marginTop: mandates.length ? 10 : 0 }} />
          </View>
        ) : null}
        {o?.nextLookAt ? (
          <Txt size={12.5} color={c.muted} style={{ textAlign: 'center' }}>
            {t(isToday(o.nextLookAt) ? 'Next look at {time}' : 'Next look tomorrow at {time}', { time: new Date(o.nextLookAt).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' }) })}
          </Txt>
        ) : null}
      </View>

      <RunaEngineSheet visible={engineSheet} onClose={() => setEngineSheet(false)} macId={macId} settings={o?.settings} onDone={() => void all.reload()} />

      <BottomSheet visible={!!menu} onClose={() => setPicked(null)} title={menu ? nameOf(menu.projectId) : undefined}>
        <SheetList
          items={[
            { id: 'open', label: t('Open project'), subtitle: menu ? nameOf(menu.projectId) : null, left: menu ? <ProjectIcon macId={macId} id={menu.projectId} name={nameOf(menu.projectId)} color={colorOf(menu.projectId)} size={24} /> : undefined },
            { id: 'edit', label: t('Change task') },
            menu?.status === 'active' ? { id: 'pause', label: t('Pause') } : { id: 'go', label: t('Go on') },
            { id: 'end', label: t('End the task'), danger: true },
          ]}
          onSelect={(k) => {
            const id = menu?.projectId
            setPicked(null)
            if (!id) return
            if (k === 'open') openChat(id)
            if (k === 'edit') afterSheet(() => task(id))
            if (k === 'pause') setActive(id, false)
            if (k === 'go') setActive(id, true)
            if (k === 'end') afterSheet(() => end(id))
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
