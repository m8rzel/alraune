// Runa's heartbeat on one Mac: when she looked and what she did, her diary, how often she looks and what she may do on her own.
import { Image, Pressable, View } from 'react-native'
import { useState } from 'react'
import { router, useLocalSearchParams } from 'expo-router'
import { RUNA_INTERVALS, RUNA_RIGHTS, type RunaLogEntry, type RunaSettings } from '@/api/contract'
import { engineLong } from '@/components/EngineSheet'
import { ProjectIcon } from '@/components/ProjectIcon'
import { runaError, runaNews, type RunaData } from '@/components/runa/parts'
import { runaEngine, RunaEngineSheet } from '@/components/runa/RunaEngine'
import { moodPicture } from '@/components/runa/RunaFigure'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetInfo, SheetList } from '@/components/Sheet'
import { Bar, Display, Loading, Notice, OptionCard, Segmented, Txt } from '@/components/ui'
import { localeTag, t, tn } from '@/i18n'
import { beatsOf, diary, hourLabel, isToday, rightsInfo, type FigureMood } from '@/lib/runa'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { fonts, useTheme } from '@/theme'

const DIARY_MOOD: Partial<Record<RunaLogEntry['kind'], FigureMood>> = { back: 'challenge', ask: 'need', fine: 'happy', reached: 'happy', next: 'think', answer: 'work', limit: 'sleep', error: 'sleep' }
const clock = (iso: string) => new Date(iso).toLocaleTimeString(localeTag(), { hour: '2-digit', minute: '2-digit' })

export default function RunaHeartbeat() {
  const { c } = useTheme()
  const { mac } = useLocalSearchParams<{ mac: string }>()
  const act = useAction()
  const [sheet, setSheet] = useState<'fromHour' | 'toHour' | 'maxRunsPerDay' | null>(null)
  const [engineSheet, setEngineSheet] = useState(false)
  const { data, error, reload, conn } = useMacData<RunaData>(
    mac,
    'runa',
    (tp) =>
      Promise.all([tp.call('runa.overview'), tp.call('projects.list')]).then(
        ([o, projects]) => ({ o, projects }),
        (err: unknown) => Promise.reject(runaError(err))
      ),
    runaNews
  )
  const frame = (children: React.ReactNode) => (
    <Screen gap={24} header={<Header nav="back" title={t('Heartbeat')} subtitle={conn?.mac.name} onNew={null} />}>
      {children}
    </Screen>
  )
  if (!data) return frame(error ? <Notice tone="error" text={error} action={t('Retry')} onAction={() => void reload()} /> : <Loading />)

  const { o, projects } = data
  const projectIcon = (id: string | null | undefined) => {
    const p = projects.find((x) => x.id === id)
    return p ? <ProjectIcon macId={mac} id={p.id} name={p.name} color={p.color} size={18} /> : null
  }
  const st = o.settings
  const save = (patch: Partial<RunaSettings>) => conn && void act(() => conn.transport.call('runa.settings.save', patch)).then(() => reload())
  const yesterday = new Date(new Date().setDate(new Date().getDate() - 1))
  const looksOn = (day: Date) => o.log.filter((e) => e.projectId && e.kind !== 'error' && isToday(e.createdAt, day))
  // In the morning yesterday says more than an empty day
  const today = looksOn(new Date())
  const showsToday = today.length > 0 || !looksOn(yesterday).length
  const looks = showsToday ? today : looksOn(yesterday)
  const acts = looks.filter((e) => e.kind !== 'idle' && e.kind !== 'fine').length
  const beats = beatsOf(looks, st)
  const entries = o.log.filter((e) => e.kind !== 'idle' && e.kind !== 'question').slice(0, 40)
  const title = !looks.length
    ? t('Today she has not looked yet.')
    : showsToday
      ? tn(looks.length, 'Today she has looked once and acted {acts} times.', 'Today she has looked {count} times and acted {acts} times.', { acts })
      : tn(looks.length, 'Yesterday she looked once and acted {acts} times.', 'Yesterday she looked {count} times and acted {acts} times.', { acts })
  const choices =
    sheet === 'maxRunsPerDay'
      ? [...new Set([5, 10, 20, 40, 80, st.maxRunsPerDay])].sort((a, b) => a - b).map((n) => ({ id: String(n), label: tn(n, 'One check', '{count} checks') }))
      : Array.from({ length: sheet === 'toHour' ? 25 : 24 }, (_, h) => ({ id: String(h), label: hourLabel(h) }))

  return frame(
    <>
      <View style={{ gap: 6 }}>
        <Display size={24} weight="semibold" style={{ lineHeight: 30, letterSpacing: -0.3 }}>
          {title}
        </Display>
        <Txt size={14.5} color={c.text2} style={{ lineHeight: 21 }}>
          {t('If there was nothing new, she went straight back to sleep. That uses none of your subscription.')}
        </Txt>
      </View>

      <View style={{ gap: 10, padding: 16, borderRadius: 20, backgroundColor: c.runa }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: beats.length > 40 ? 1 : 2, height: 104 }} accessible accessibilityRole="image" accessibilityLabel={t('Looks by time of day')}>
          {beats.map((b, k) => (
            // Slightly uneven like a pulse
            <View key={k} style={{ flex: 1, borderRadius: 4, height: b.kind === 2 ? 70 + ((k * 13) % 33) : b.kind === 1 ? 14 + ((k * 7) % 10) : 5, backgroundColor: b.kind === 2 ? c.accent : b.kind === 1 ? c.runaBar : c.runa2 }} />
          ))}
        </View>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          {[0, 0.5, 1].map((f) => (
            <Txt key={f} size={12} color={c.muted} style={{ fontFamily: fonts.label }}>
              {beats[Math.round(f * (beats.length - 1))].at}
            </Txt>
          ))}
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
          <Legend color={c.accent} text={t('acted')} />
          <Legend color={c.runaBar} text={t('looked, nothing to do')} />
        </View>
      </View>

      <View style={{ gap: 10 }}>
        <Txt weight="semibold">{t('How often does she look?')}</Txt>
        <Segmented options={RUNA_INTERVALS.map((n) => ({ id: String(n), label: t('{n} min', { n }, 'runa') }))} value={String(st.intervalMinutes)} onChange={(n) => save({ intervalMinutes: Number(n) })} />
        <SheetInfo
          rows={[
            { label: t('Awake from', undefined, 'runa'), value: hourLabel(st.fromHour), onPress: () => setSheet('fromHour') },
            { label: t('Awake until', undefined, 'runa'), value: hourLabel(st.toHour), onPress: () => setSheet('toHour') },
            { label: t('At most per day'), value: tn(st.maxRunsPerDay, 'One check', '{count} checks'), onPress: () => setSheet('maxRunsPerDay') },
          ]}
        />
        <Bar value={o.runsToday / st.maxRunsPerDay} />
        <Txt size={13} color={c.text2} style={{ lineHeight: 19 }}>
          {`${t('Used today: {n} of {max}', { n: o.runsToday, max: st.maxRunsPerDay })}. ${t('When a thread is finished, she wakes up at once.')}`}
        </Txt>
      </View>

      <View style={{ gap: 10 }}>
        <Txt weight="semibold">{t('What does she check with?')}</Txt>
        <SheetInfo rows={[{ label: t('Harness and model'), value: engineLong(runaEngine(st), t('Automatic')), onPress: () => setEngineSheet(true) }]} />
      </View>

      <View style={{ gap: 8 }}>
        <Txt weight="semibold">{t('What may she do on her own?')}</Txt>
        {RUNA_RIGHTS.map((r) => (
          <OptionCard key={r} on={st.rights === r} title={rightsInfo(r).name} subtitle={rightsInfo(r).text} onPress={() => save({ rights: r })} />
        ))}
      </View>

      <View>
        <Txt weight="semibold" style={{ paddingBottom: 6 }}>
          {t('Diary')}
        </Txt>
        {entries.length ? null : <Txt color={c.muted}>{t('Nothing in it yet.')}</Txt>}
        {entries.map((e) => (
          <Pressable
            key={e.id}
            disabled={!e.projectId}
            onPress={() => router.push({ pathname: '/project/[id]', params: { id: e.projectId ?? '', mac } })}
            accessibilityRole={e.projectId ? 'button' : undefined}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 10, borderTopWidth: 1, borderTopColor: c.line, opacity: pressed ? 0.6 : 1 })}
          >
            <Image source={moodPicture(DIARY_MOOD[e.kind] ?? 'idle')} resizeMode="contain" accessible={false} style={{ width: 40, height: 44, borderRadius: 10, backgroundColor: c.runa }} />
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {projectIcon(e.projectId)}
                <Txt size={14.5} weight="semibold" lines={1} style={{ flex: 1 }}>
                  {e.projectId ? (projects.find((p) => p.id === e.projectId)?.name ?? '') : 'Runa'}
                </Txt>
                <Txt size={12.5} color={c.muted}>
                  {[isToday(e.createdAt) ? null : new Date(e.createdAt).toLocaleDateString(localeTag(), { weekday: 'short' }), clock(e.createdAt)].filter(Boolean).join(' ')}
                </Txt>
              </View>
              <Txt size={14} color={c.text2} lines={4} style={{ lineHeight: 20 }}>
                {e.kind === 'error' ? t('Did not work: {error}', { error: e.text }) : diary(e.text).head}
              </Txt>
            </View>
          </Pressable>
        ))}
      </View>

      <RunaEngineSheet visible={engineSheet} onClose={() => setEngineSheet(false)} macId={mac} settings={st} onDone={() => void reload()} />

      <BottomSheet visible={!!sheet} onClose={() => setSheet(null)} title={sheet === 'maxRunsPerDay' ? t('At most per day') : sheet === 'toHour' ? t('Awake until', undefined, 'runa') : t('Awake from', undefined, 'runa')}>
        <SheetList
          items={choices}
          selected={sheet ? String(st[sheet]) : null}
          onSelect={(n) => {
            if (sheet) save({ [sheet]: Number(n) })
            setSheet(null)
          }}
        />
      </BottomSheet>
    </>
  )
}

function Legend({ color, text }: { color: string; text: string }) {
  const { c } = useTheme()
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: color }} />
      <Txt size={12.5} color={c.text2}>
        {text}
      </Txt>
    </View>
  )
}
