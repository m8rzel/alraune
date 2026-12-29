// Runa in one project: call her in, what she already knows, and with a task the round she is in and what is still missing.
import { useState } from 'react'
import { Alert, View } from 'react-native'
import { router, useLocalSearchParams } from 'expo-router'
import { Check, X } from 'lucide-react-native'
import type { Project, RunaBrief, RunaOverview, Thread } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { ProjectIcon } from '@/components/ProjectIcon'
import { runaError } from '@/components/runa/parts'
import { RunaFigure } from '@/components/runa/RunaFigure'
import { Header, Screen } from '@/components/Screen'
import { Button, Display, Loading, Notice, Txt } from '@/components/ui'
import { t, tn } from '@/i18n'
import { harnessMeta } from '@/lib/format'
import { diary, mandateState, moodOf, moodOfMandate } from '@/lib/runa'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useTheme } from '@/theme'

interface Data {
  o: RunaOverview
  b: RunaBrief
  project: Project | undefined
  threads: Thread[]
}

export default function RunaProject() {
  const { c } = useTheme()
  const { id, mac } = useLocalSearchParams<{ id: string; mac: string }>()
  const act = useAction()
  const [pending, setPending] = useState<string | null>(null)
  const { data, error, reload, conn } = useMacData<Data>(
    mac,
    `runa-project:${id}`,
    (tp) =>
      Promise.all([tp.call('runa.overview'), tp.call('runa.brief', id), tp.call('projects.list'), tp.call('threads.list', id)]).then(
        ([o, b, ps, threads]) => ({ o, b, project: ps.find((p) => p.id === id), threads }),
        (err: unknown) => Promise.reject(runaError(err))
      ),
    (e) => e.type === 'runa.updated' || (e.type === 'thread.updated' && e.projectId === id)
  )
  const m = data?.b.mandate ?? null
  const busy = !!data?.o.busy.includes(id)
  const locked = !!data?.project?.lockedByDevice
  const last = data?.o.log.find((e) => e.projectId === id && e.kind !== 'idle' && e.kind !== 'error')?.kind
  const review = data?.threads.filter((x) => x.status === 'review').length ?? 0
  const running = data?.threads.filter((x) => x.status === 'running' || x.status === 'queued').length ?? 0
  const now = [running && t('{n} in progress', { n: running }), review && t('{n} ready for review', { n: review })].filter(Boolean).join(', ')

  const run = async (key: string, fn: (tp: Transport) => Promise<unknown>) => {
    if (!conn) return false
    setPending(key)
    const ok = await act(() => fn(conn.transport))
    setPending(null)
    return ok
  }
  const task = () => router.push({ pathname: '/runa-task', params: { mac, project: id } })
  const end = () =>
    Alert.alert(t('End the task?'), t('Runa no longer looks after “{name}” on her own. You can still call her in.', { name: data?.project?.name ?? '' }), [
      { text: t('Cancel'), style: 'cancel' },
      { text: t('End the task'), style: 'destructive', onPress: () => void run('end', (tp) => tp.call('runa.mandate.end', id)) },
    ])
  // Your own tap, so the coordinator gets it as your word
  const enough = () =>
    run('enough', async (tp) => {
      await tp.call('chat.send', id, t('That is enough for me. Please apply it.'))
      await tp.call('runa.mandate.end', id)
    })

  const goal = (m?.goal ?? '').trim().replace(/[.!]$/, '')
  const [title, sub] = busy
    ? [t('Runa is having a look'), t('Her answer appears in the chat.')]
    : !m
      ? [t('Runa is not here'), t('Call her in when you want a second opinion.')]
      : m.status === 'waiting'
        ? [t('Runa needs you'), diary(m.note).head]
        : m.status === 'reached'
          ? [t('Goal reached'), diary(m.note).head]
          : m.status === 'paused'
            ? [t('Runa is taking a break'), t('Until: {goal}', { goal })]
            : m.round
              ? [t('Round {round} of {max}', { round: m.round, max: m.maxRounds }), tn(m.maxRounds, 'After one round without a result she asks you.', 'After {count} rounds without a result she asks you.')]
              : [t('Runa stays with it'), t('Until: {goal}', { goal })]
  const heads = data?.b.heads

  return (
    <Screen bg={c.runa} gap={0} fill header={<Header nav="back" title="Runa" subtitle={data?.project?.name} icon={data?.project ? <ProjectIcon macId={mac} id={id} name={data.project.name} color={data.project.color} size={20} /> : null} onNew={null} />}>
      {!data ? (
        error ? <Notice tone="error" text={error} action={t('Retry')} onAction={() => void reload()} /> : <Loading />
      ) : (
        <>
          <View style={{ gap: 6, paddingTop: 4, paddingHorizontal: 6 }}>
            <Display size={23} weight="semibold" style={{ textAlign: 'center', lineHeight: 29, letterSpacing: -0.3 }}>
              {title}
            </Display>
            {sub ? (
              <Txt size={14} color={c.text2} style={{ textAlign: 'center', lineHeight: 20 }}>
                {sub}
              </Txt>
            ) : null}
          </View>
          <RunaFigure
            style={{ height: 270, marginHorizontal: -18 }}
            mood={busy ? 'think' : m ? moodOfMandate(m, false, last) : moodOf(data.o, id)}
            role={m?.role}
            leaves={m ? [mandateState(m, busy).leaf] : ['work', 'work', 'wait', 'calm']}
            cy={0.45}
            zoom={0.9}
          />
          <View style={{ flexGrow: 1, marginHorizontal: -18, paddingHorizontal: 20, paddingTop: 22, paddingBottom: 40, gap: 20, borderTopLeftRadius: 28, borderTopRightRadius: 28, backgroundColor: c.bg }}>
            {locked ? <Notice text={t('Running on {device} – read-only here.', { device: data.project?.lockedByDevice ?? '' })} /> : null}
            <View style={{ gap: 8 }}>
              {busy ? (
                <Button title={t('Stop')} variant="sec" busy={pending === 'stop'} onPress={() => void run('stop', (tp) => tp.call('runa.stop', id))} />
              ) : (
                <Button title={t('Call Runa in')} disabled={locked} busy={pending === 'ask'} onPress={() => void run('ask', (tp) => tp.call('runa.ask', id))} />
              )}
              {m?.status === 'waiting' ? <Button title={t('Answer in the chat')} variant="sec" onPress={() => router.push({ pathname: '/project/[id]', params: { id, mac } })} /> : null}
              {m && review ? <Button title={t('Enough for me, apply it')} variant="sec" disabled={locked} busy={pending === 'enough'} onPress={() => void enough()} /> : null}
              {m ? (
                <Button
                  title={m.status === 'active' ? t('Pause Runa here') : t('Go on')}
                  variant="sec"
                  disabled={locked}
                  busy={pending === 'active'}
                  onPress={() => void run('active', (tp) => tp.call('runa.mandate.setActive', id, m.status !== 'active'))}
                />
              ) : null}
            </View>

            {m ? (
              <View style={{ gap: 10 }}>
                <Txt weight="semibold">{t('It is only done when')}</Txt>
                {(m.done.length ? m.done : [m.goal]).map((d, i) => {
                  const met = m.status === 'reached' || (m.done.length ? !!m.met[i] : false)
                  const judged = m.status === 'reached' || (m.done.length > 0 && m.met.length > 0)
                  return (
                    <View key={i} style={{ flexDirection: 'row', gap: 10 }} accessible accessibilityLabel={`${d}, ${met ? t('proven') : judged ? t('still open') : t('not checked yet')}`}>
                      <View style={{ width: 18, height: 21, alignItems: 'center', justifyContent: 'center' }}>
                        {met ? <Check size={18} color={c.ok} strokeWidth={2.2} /> : judged ? <X size={18} color={c.danger} strokeWidth={2.2} /> : <View style={{ width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, borderColor: c.muted }} />}
                      </View>
                      <Txt style={{ flex: 1, lineHeight: 21 }}>{d}</Txt>
                    </View>
                  )
                })}
              </View>
            ) : null}

            <View style={{ gap: 12, padding: 16, borderRadius: 18, backgroundColor: c.raised }}>
              <Txt weight="semibold">{t('What she already knows')}</Txt>
              <Fact label={t('Goal', undefined, 'runa')} text={data.b.goal ?? t('No goal yet. Call her in, she will suggest one.')} />
              {data.b.decided ? <Fact label={t('Decided by you')} text={data.b.decided} /> : null}
              {data.b.milestones.total > 0 ? <Fact label={t('Milestones')} text={t('{done} of {total} reached', { ...data.b.milestones })} /> : null}
              <Fact label={t('Current state')} text={now || t('Nothing is running right now')} />
              {m && heads ? (
                <Fact
                  label={heads.builds === heads.checks ? t('One head for both') : t('Two different heads')}
                  text={
                    heads.builds === heads.checks
                      ? t('{builds} has built it and also checks it. With a second harness she would see more.', { builds: harnessMeta(heads.builds).label })
                      : t('{builds} has built it, {checks} checks it. So the same model does not miss the same mistake twice.', { builds: harnessMeta(heads.builds).label, checks: harnessMeta(heads.checks).label })
                  }
                />
              ) : null}
            </View>

            <View style={{ gap: 8 }}>
              <Button title={m ? t('Change task') : t('Give a task')} variant="ghost" disabled={locked} onPress={task} />
              {m ? <Button title={t('End the task')} variant="danger" disabled={locked} busy={pending === 'end'} onPress={end} /> : null}
            </View>
          </View>
        </>
      )}
    </Screen>
  )
}

function Fact({ label, text }: { label: string; text: string }) {
  const { c } = useTheme()
  return (
    <View style={{ gap: 2 }}>
      <Txt size={12.5} color={c.muted}>
        {label}
      </Txt>
      <Txt size={14.5} selectable style={{ lineHeight: 21 }}>
        {text}
      </Txt>
    </View>
  )
}
