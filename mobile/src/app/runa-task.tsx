// Give Runa a task: project, role, goal, when it is done, how hard she pushes. An existing task or the project's goal is filled in.
import { useState } from 'react'
import { Image, Pressable, ScrollView, TextInput, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { LockKeyhole, Plus, X } from 'lucide-react-native'
import { INBOX_PROJECT_ID, RUNA_ROLES, RUNA_TONES, type Project, type RunaBrief, type RunaMandateInput } from '@/api/contract'
import { ProjectIcon } from '@/components/ProjectIcon'
import { runaError } from '@/components/runa/parts'
import { ROLE_PICTURE } from '@/components/runa/RunaFigure'
import { SheetPage } from '@/components/SheetPage'
import { Button, Chip, IconButton, Loading, Notice, Segmented, Txt } from '@/components/ui'
import { getLocale, t } from '@/i18n'
import { quickMandate, roleInfo, toneName } from '@/lib/runa'
import { inProjectOrder } from '@/lib/sidebar'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSidebar } from '@/state/sidebar'
import { fonts, useTheme } from '@/theme'

const ROUNDS = ['3', '6', '10', '20']
const MAX_DONE = 12

export default function RunaTask() {
  const { c } = useTheme()
  const params = useLocalSearchParams<{ mac?: string; project?: string }>()
  const { conns } = useRemote()
  const { macs } = useSidebar()
  const macId = params.mac || (conns.find((x) => x.state === 'online') ?? conns[0])?.mac.id
  const [projectId, setProjectId] = useState<string | undefined>(params.project)
  const projects = useMacData<Project[]>(macId, 'projects', (tp) => tp.call('projects.list'), (e) => e.type === 'projects.changed')
  const free = inProjectOrder(macs, (projects.data ?? []).filter((p) => !p.archived && !p.lockedByDevice && p.id !== INBOX_PROJECT_ID), (p) => p.id, getLocale())
  // Loaded once per project: an event must not overwrite what is being typed
  const brief = useMacData<{ id: string; b: RunaBrief } | null>(
    macId,
    `runa-brief:${projectId ?? ''}`,
    (tp) =>
      projectId
        ? tp.call('runa.brief', projectId).then(
            (b) => ({ id: projectId, b }),
            (err: unknown) => Promise.reject(runaError(err))
          )
        : Promise.resolve(null),
    () => false
  )
  const loaded = brief.data?.id === projectId ? brief.data : null
  return (
    <SheetPage title={loaded?.b.mandate ? t('Change task') : t('Give a task')}>
      <ScrollView style={{ flex: 1 }} contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 24, gap: 22 }} keyboardShouldPersistTaps="handled" automaticallyAdjustKeyboardInsets>
        <Section title={t('Project')}>
          {projects.error && !projects.data ? <Notice tone="error" text={projects.error} /> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {free.map((p) => (
              <Chip key={p.id} variant={p.id === projectId ? 'on' : 'default'} icon={<ProjectIcon macId={macId} id={p.id} name={p.name} color={p.color} size={18} />} onPress={() => setProjectId(p.id)}>
                {p.name}
              </Chip>
            ))}
          </View>
          {projectId ? null : (
            <Txt size={13.5} color={c.muted}>
              {t('Choose the project she should look after.')}
            </Txt>
          )}
        </Section>
        {brief.error && !loaded ? <Notice tone="error" text={brief.error} action={t('Retry')} onAction={() => void brief.reload()} /> : null}
        {projectId && !loaded && !brief.error ? <Loading /> : null}
        {/* The fields belong to one project: another one starts with its own task or goal */}
        {loaded && macId ? <Fields key={loaded.id} macId={macId} projectId={loaded.id} brief={loaded.b} /> : null}
      </ScrollView>
    </SheetPage>
  )
}

function Fields({ macId, projectId, brief }: { macId: string; projectId: string; brief: RunaBrief }) {
  const { c } = useTheme()
  const insets = useSafeAreaInsets()
  const { conn } = useRemote()
  const act = useAction()
  const m = brief.mandate
  const [v, setV] = useState<RunaMandateInput>(() =>
    m ? { projectId, role: m.role, persona: m.persona, tone: m.tone, goal: m.goal, done: m.done, maxRounds: m.maxRounds } : quickMandate(projectId, brief.goal ?? '')
  )
  const [busy, setBusy] = useState(false)
  const set = (patch: Partial<RunaMandateInput>) => setV((x) => ({ ...x, ...patch }))
  const input = { borderWidth: 1, borderColor: c.line2, borderRadius: 14, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 10, fontFamily: fonts.regular, fontSize: 15, color: c.ink, backgroundColor: c.bg, textAlignVertical: 'top' } as const

  const save = async () => {
    const tp = conn(macId)?.transport
    if (!tp) return
    setBusy(true)
    const ok = await act(() => tp.call('runa.mandate.save', { ...v, done: v.done.map((x) => x.trim()).filter(Boolean) }))
    setBusy(false)
    if (ok) router.back()
  }

  return (
    <>
      <Section title={t('Stay with it until …')}>
        <TextInput value={v.goal} onChangeText={(goal) => set({ goal })} multiline maxLength={1200} accessibilityLabel={t('Stay with it until …')} placeholder={t('e.g. the checkout works without errors')} placeholderTextColor={c.muted} style={[input, { minHeight: 76 }]} />
        {brief.goal && v.goal === brief.goal ? (
          <Txt size={13} color={c.muted}>
            {t('This is the goal from the project, you do not have to explain it again.')}
          </Txt>
        ) : null}
      </Section>

      <Section title={t('Which role should she play?')}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }} accessibilityRole="radiogroup">
          {RUNA_ROLES.map((r) => {
            const on = v.role === r
            return (
              <Pressable
                key={r}
                onPress={() => set({ role: r })}
                accessibilityRole="radio"
                accessibilityState={{ checked: on }}
                accessibilityLabel={`${roleInfo(r).name}, ${roleInfo(r).text}`}
                style={{ flexBasis: '46%', flexGrow: 1, gap: 4, padding: 12, borderRadius: 16, borderWidth: 2, borderColor: on ? c.runaLine : c.line, backgroundColor: on ? c.runa : c.bg }}
              >
                <Image source={ROLE_PICTURE[r]} resizeMode="contain" accessible={false} style={{ width: '100%', height: 104 }} />
                <Txt weight="semibold">{roleInfo(r).name}</Txt>
                <Txt size={12.5} color={c.text2}>
                  {roleInfo(r).text}
                </Txt>
              </Pressable>
            )
          })}
        </View>
        <TextInput value={v.persona} onChangeText={(persona) => set({ persona })} multiline maxLength={600} accessibilityLabel={t('Describe the role in your own words (optional)')} placeholder={t('Describe the role in your own words (optional)')} placeholderTextColor={c.muted} style={[input, { minHeight: 64 }]} />
      </Section>

      <Section title={t('It is only done when')}>
        {v.done.map((d, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <TextInput
              value={d}
              autoFocus={!d}
              onChangeText={(x) => set({ done: v.done.map((y, k) => (k === i ? x.replace(/\n/g, ' ') : y)) })}
              accessibilityLabel={t('Condition {n}', { n: i + 1 })}
              placeholder={t('e.g. an order goes through from start to finish')}
              placeholderTextColor={c.muted}
              multiline
              style={[input, { flex: 1 }]}
            />
            <IconButton label={t('Remove')} onPress={() => set({ done: v.done.filter((_, k) => k !== i) })} icon={<X size={18} color={c.muted} strokeWidth={1.8} />} />
          </View>
        ))}
        {v.done.length < MAX_DONE ? <Button title={t('Add a condition')} variant="ghost" height={40} icon={<Plus size={16} color={c.ink} strokeWidth={1.8} />} onPress={() => set({ done: [...v.done, ''] })} /> : null}
      </Section>

      <Section title={t('How hard does she push?')}>
        <Segmented options={RUNA_TONES.map((x) => ({ id: x, label: toneName(x) }))} value={v.tone} onChange={(tone) => set({ tone })} />
      </Section>
      <Section title={t('Rounds without a result before she asks you')}>
        <Segmented options={[...new Set([...ROUNDS, String(v.maxRounds)])].sort((a, b) => Number(a) - Number(b)).map((n) => ({ id: n, label: n }))} value={String(v.maxRounds)} onChange={(n) => set({ maxRounds: Number(n) })} />
      </Section>

      <Section title={t('Never without your yes')}>
        {[t('putting something live or publishing it'), t('spending money or sending messages'), t('deleting data')].map((x) => (
          <View key={x} style={{ flexDirection: 'row', gap: 10 }}>
            <LockKeyhole size={17} color={c.runaInk} strokeWidth={1.9} />
            <Txt size={14.5} style={{ flex: 1 }}>
              {x}
            </Txt>
          </View>
        ))}
      </Section>
      <Button title={m ? t('Save task') : t('Give the task')} onPress={() => void save()} busy={busy} disabled={!v.goal.trim()} height={48} style={{ marginBottom: insets.bottom }} />
    </>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <View style={{ gap: 10 }}>
      <Txt weight="semibold">{title}</Txt>
      {children}
    </View>
  )
}
