// Start (Main.dc.html): Lage über alle Macs – braucht dich, läuft gerade, zuletzt – und Eingabe an den Koordinator.
import { useState } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { ChevronRight, Folder, GitBranch, Monitor, SquarePen } from 'lucide-react-native'
import { THREAD_STATUS_LABELS, type Decision, type Project, type RemoteStatus, type Thread } from '@/api/contract'
import { BrandLockup } from '@/components/BrandMark'
import { Composer } from '@/components/Composer'
import { DrawerButton, Screen, TopBar } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Card, Chip, Display, Dot, Group, HarnessBadge, IconButton, Notice, Pill, Row, SectionHeader, Txt } from '@/components/ui'
import { greeting, harnessMeta, needsYou, relTime, statusDot } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { mergeProjects, type ProjectRef } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

interface Waiting {
  key: string
  macId: string
  deviceName: string
  kind: 'decision' | 'thread'
  title: string
  sub: string
  decision?: Decision
  thread?: Thread
}

export default function Home() {
  const { c } = useTheme()
  const { conns, demo } = useRemote()
  const { settings } = useSettings()
  const act = useAction()
  const [picker, setPicker] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)

  const projects = useMacsData<Project[]>('home-projects', (t) => t.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const status = useMacsData<RemoteStatus>(
    'home-status',
    (t) => t.call('remote.status'),
    (e) => e.type === 'thread.updated' || e.type === 'projects.changed'
  )
  const decisions = useMacsData<{ decision: Decision; project: string }[]>(
    'home-decisions',
    async (t) => {
      const ps = (await t.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(ps.map(async (p) => (await t.call('decisions.list', p.id)).map((d) => ({ decision: d, project: p.name }))))
      return lists.flat().filter((x) => x.decision.status === 'open')
    },
    (e) => e.type === 'decision.updated' || e.type === 'projects.changed'
  )

  const refs = mergeProjects(projects.results)
  const projectName = (macId: string, id: string) => projects.results.find((r) => r.conn.mac.id === macId)?.data?.find((p) => p.id === id)?.name ?? ''

  const waiting: Waiting[] = [
    ...decisions.results.flatMap((r) =>
      (r.data ?? []).map((x) => ({
        key: `d:${r.conn.mac.id}:${x.decision.id}`,
        macId: r.conn.mac.id,
        deviceName: r.conn.mac.name,
        kind: 'decision' as const,
        title: x.decision.question,
        sub: `${x.project} · Entscheidung · vor ${relTime(x.decision.createdAt)}`,
        decision: x.decision,
      }))
    ),
    ...status.results.flatMap((r) =>
      (r.data?.activeThreads ?? [])
        .filter((t) => needsYou(t.status))
        .map((t) => ({
          key: `t:${r.conn.mac.id}:${t.id}`,
          macId: r.conn.mac.id,
          deviceName: r.conn.mac.name,
          kind: 'thread' as const,
          title: t.title,
          sub: [THREAD_STATUS_LABELS[t.status], t.stepText].filter(Boolean).join(' · '),
          thread: t,
        }))
    ),
  ]

  const running = status.results.flatMap((r) =>
    (r.data?.activeThreads ?? []).filter((t) => t.status === 'running' || t.status === 'queued').map((t) => ({ t, macId: r.conn.mac.id, deviceName: r.conn.mac.name }))
  )
  const online = conns.filter((x) => x.state === 'online').length
  const offline = conns.filter((x) => x.state === 'offline')

  const target: ProjectRef | undefined = refs.find((p) => `${p.macId}:${p.project.id}` === chosen) ?? refs.find((p) => !p.project.lockedByDevice)
  const send = async (text: string) => {
    if (!target) return false
    const tr = conns.find((x) => x.mac.id === target.macId)?.transport
    if (!tr) return false
    const ok = await act(() => tr.call('chat.send', target.project.id, text))
    if (ok) router.push({ pathname: '/project/[id]', params: { id: target.project.id, mac: target.macId } })
    return ok
  }

  return (
    <Screen
      top={
        <TopBar
          left={<DrawerButton />}
          titleNode={<BrandLockup />}
          right={<IconButton label="Neuer Thread" onPress={() => router.push('/new-thread')} icon={<SquarePen size={21} color={c.ink} strokeWidth={1.8} />} />}
        />
      }
      footer={
        <Composer
          placeholder="Was soll Alraune erledigen?"
          onSend={send}
          pills={
            <>
              <Pill
                label={`Projekt: ${target?.project.name ?? 'keins'}, ändern`}
                onPress={() => setPicker(true)}
                icon={<Folder size={13} color={c.text2} strokeWidth={1.8} />}
              >
                {target?.project.name ?? 'Projekt wählen'}
              </Pill>
              {target && conns.length > 1 ? <Pill icon={<Monitor size={13} color={c.text2} strokeWidth={1.8} />}>{target.deviceName}</Pill> : null}
            </>
          }
        />
      }
    >
      <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
        <Chip icon={<Dot kind={online ? 'run' : 'off'} />} onPress={() => router.navigate('/devices')} label="Geräte anzeigen">
          {`${online} ${online === 1 ? 'Gerät' : 'Geräte'} online`}
        </Chip>
        {waiting.length ? <Chip icon={<Dot kind="wait" />}>{`${waiting.length} ${waiting.length === 1 ? 'braucht' : 'brauchen'} dich`}</Chip> : null}
      </View>

      <Display style={{ paddingTop: 6, paddingHorizontal: 2 }}>{greeting(settings.userName)}</Display>

      {demo ? <Notice text="Demo-Modus: Beispieldaten, kein Mac verbunden." action="Mac eintragen" onAction={() => router.push('/add-mac')} /> : null}
      {!demo && offline.length ? (
        <Notice tone="error" text={`${offline.map((o) => o.mac.name).join(', ')}: ${offline[0].error ?? 'nicht erreichbar'}`} action="Geräte" onAction={() => router.navigate('/devices')} />
      ) : null}

      {waiting.length ? (
        <View style={{ gap: 8 }}>
          <SectionHeader title="Braucht dich" />
          {waiting.map((w) => (
            <Card
              key={w.key}
              tone={w.kind === 'decision' ? 'warn' : 'default'}
              label={`${w.title} öffnen`}
              onPress={() =>
                w.kind === 'decision' && w.decision
                  ? router.push({ pathname: '/project/[id]', params: { id: w.decision.projectId, mac: w.macId } })
                  : w.thread && router.push({ pathname: '/thread/[id]', params: { id: w.thread.id, mac: w.macId } })
              }
              style={{ flexDirection: 'row', gap: 12 }}
            >
              <View style={{ paddingTop: 5 }}>
                {w.kind === 'decision' ? <Dot kind="wait" /> : <GitBranch size={18} color={c.ok} strokeWidth={1.8} />}
              </View>
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Txt weight="semibold">{w.title}</Txt>
                <Txt size={13} color={c.muted} lines={1}>
                  {conns.length > 1 ? `${w.sub} · ${w.deviceName}` : w.sub}
                </Txt>
              </View>
              <View style={{ alignSelf: 'center' }}>
                <ChevronRight size={18} color={c.muted} strokeWidth={1.8} />
              </View>
            </Card>
          ))}
        </View>
      ) : null}

      <View style={{ gap: 8 }}>
        <SectionHeader title="Läuft gerade" action="Alle Geräte" onAction={() => router.navigate('/devices')} />
        {running.length ? (
          <Group>
            {running.map(({ t, macId, deviceName }, i) => (
              <Row
                key={`${macId}:${t.id}`}
                first={i === 0}
                left={<HarnessBadge harness={t.harness} />}
                title={t.title}
                subtitle={[projectName(macId, t.projectId), deviceName, relTime(t.createdAt)].filter(Boolean).join(' · ')}
                right={<Dot kind={statusDot(t.status)} />}
                label={`${t.title}, ${harnessMeta(t.harness).label} auf ${deviceName}`}
                onPress={() => router.push({ pathname: '/thread/[id]', params: { id: t.id, mac: macId } })}
              />
            ))}
          </Group>
        ) : (
          <Txt size={14} color={c.muted}>
            {status.loading ? 'Lade …' : 'Gerade läuft nichts.'}
          </Txt>
        )}
      </View>

      <View style={{ gap: 8 }}>
        <SectionHeader title="Zuletzt" action="Alle Projekte" onAction={() => router.navigate('/projects')} />
        {refs.length ? (
          <Group>
            {refs.slice(0, 5).map((p, i) => (
              <Row
                key={`${p.macId}:${p.project.id}`}
                first={i === 0}
                left={<Folder size={20} color={c.muted} strokeWidth={1.8} />}
                title={p.project.name}
                subtitle={p.project.lockedByDevice ? `läuft auf ${p.project.lockedByDevice}` : [conns.length > 1 ? p.deviceName : null, relTime(p.project.updatedAt)].filter(Boolean).join(' · ')}
                chevron
                onPress={() => router.push({ pathname: '/project/[id]', params: { id: p.project.id, mac: p.macId } })}
              />
            ))}
          </Group>
        ) : (
          <Txt size={14} color={c.muted}>
            {projects.loading ? 'Lade …' : 'Noch keine Projekte.'}
          </Txt>
        )}
      </View>

      <BottomSheet visible={picker} onClose={() => setPicker(false)} title="Projekt für den Koordinator">
        <SheetList
          items={refs.map((p) => ({
            id: `${p.macId}:${p.project.id}`,
            label: p.project.name,
            subtitle: p.project.lockedByDevice ? undefined : p.deviceName,
            disabledHint: p.project.lockedByDevice ? `läuft auf ${p.project.lockedByDevice}` : undefined,
          }))}
          selected={target ? `${target.macId}:${target.project.id}` : null}
          onSelect={(id) => {
            setChosen(id)
            setPicker(false)
          }}
        />
      </BottomSheet>
    </Screen>
  )
}
