// Start als ruhige Seite wie in der Claude-iOS-App: große Begrüßung, darunter das Eingabefeld an den Koordinator,
// dann schlichte Listen „Braucht dich“ und „Läuft gerade“ über alle Macs.
import { useState } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { THREAD_STATUS_LABELS, type Decision, type Project, type RemoteStatus, type Thread } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { Header, Screen } from '@/components/Screen'
import { BottomSheet, SheetList } from '@/components/Sheet'
import { Display, Dot, Label, Txt } from '@/components/ui'
import { greeting, needsYou, relTime, statusDot, type DotKind } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { mergeProjects, type ProjectRef } from '@/state/aggregate'
import { useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'

interface Item {
  key: string
  dot: DotKind
  title: string
  sub: string
  open: () => void
}

export default function Home() {
  const { c } = useTheme()
  const { conns, demo } = useRemote()
  const { settings } = useSettings()
  const act = useAction()
  const [picker, setPicker] = useState(false)
  const [chosen, setChosen] = useState<string | null>(null)

  const projects = useMacsData<Project[]>('home-projects', (t) => t.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const status = useMacsData<RemoteStatus>('home-status', (t) => t.call('remote.status'), (e) => e.type === 'thread.updated' || e.type === 'projects.changed')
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
  const openThread = (t: Thread, macId: string) => router.push({ pathname: '/thread/[id]', params: { id: t.id, mac: macId } })

  const waiting: Item[] = [
    ...decisions.results.flatMap((r) =>
      (r.data ?? []).map((x) => ({
        key: `d:${r.conn.mac.id}:${x.decision.id}`,
        dot: 'wait' as const,
        title: x.decision.question,
        sub: [x.project, r.conn.mac.name].join(' · '),
        open: () => router.push({ pathname: '/project/[id]', params: { id: x.decision.projectId, mac: r.conn.mac.id } }),
      }))
    ),
    ...status.results.flatMap((r) =>
      (r.data?.activeThreads ?? [])
        .filter((t) => needsYou(t.status))
        .map((t) => ({
          key: `t:${r.conn.mac.id}:${t.id}`,
          dot: 'wait' as const,
          title: t.title,
          sub: [projectName(r.conn.mac.id, t.projectId), r.conn.mac.name].filter(Boolean).join(' · '),
          open: () => openThread(t, r.conn.mac.id),
        }))
    ),
  ]

  const running: Item[] = status.results.flatMap((r) =>
    (r.data?.activeThreads ?? [])
      .filter((t) => t.status === 'running' || t.status === 'queued')
      .map((t) => ({
        key: `r:${r.conn.mac.id}:${t.id}`,
        dot: statusDot(t.status),
        title: t.title,
        sub: [projectName(r.conn.mac.id, t.projectId), r.conn.mac.name, t.status === 'queued' ? THREAD_STATUS_LABELS.queued : relTime(t.createdAt)].filter(Boolean).join(' · '),
        open: () => openThread(t, r.conn.mac.id),
      }))
  )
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
    <Screen header={<Header nav="menu" />} gap={0}>
      <Display size={32} style={{ paddingTop: 28, paddingBottom: 22, paddingHorizontal: 2 }}>
        {greeting(settings.userName)}
      </Display>

      <Composer
        inline
        minLines={2}
        placeholder="Was soll Alraune erledigen?"
        onSend={send}
        onPlus={() => setPicker(true)}
        context={target ? [target.project.name, target.deviceName].join(' · ') : projects.loading ? null : 'Kein Projekt frei'}
      />

      {demo ? (
        <Pressable onPress={() => router.push('/add-mac')} accessibilityRole="link" accessibilityLabel="Demo-Modus mit Beispieldaten. Mac eintragen" style={{ paddingTop: 12, alignSelf: 'center' }}>
          <Txt size={12.5} color={c.muted} lines={1}>
            {'Demo-Modus mit Beispieldaten · '}
            <Txt size={12.5} color={c.link}>
              Mac eintragen
            </Txt>
          </Txt>
        </Pressable>
      ) : null}
      {!demo && offline.length ? (
        <Txt size={12.5} color={c.danger} lines={1} style={{ paddingTop: 12, textAlign: 'center' }}>
          {`${offline.map((o) => o.mac.name).join(', ')} nicht erreichbar`}
        </Txt>
      ) : null}

      {waiting.length ? <PlainList title="Braucht dich" items={waiting} /> : null}
      {running.length ? <PlainList title="Läuft gerade" items={running} /> : null}
      {!waiting.length && !running.length && !status.loading ? (
        <Txt size={14} color={c.muted} style={{ paddingTop: 32, textAlign: 'center' }}>
          Nichts wartet auf dich, gerade läuft nichts.
        </Txt>
      ) : null}

      <BottomSheet visible={picker} onClose={() => setPicker(false)} title="Wohin geht die Nachricht?">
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
        <Txt size={12.5} color={c.muted} style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 }}>
          Das Modell wählt der Koordinator auf dem Mac. Für einen eigenen Thread mit Modellwahl oben auf „Neu“ tippen.
        </Txt>
      </BottomSheet>
    </Screen>
  )
}

/** Schlichte Liste ohne Kartenflächen: Punkt, Titel, darunter klein Projekt · Mac. */
function PlainList({ title, items }: { title: string; items: Item[] }) {
  const { c } = useTheme()
  return (
    <View style={{ paddingTop: 30 }}>
      <Label style={{ paddingHorizontal: 2, paddingBottom: 4 }}>{title}</Label>
      {items.map((it) => (
        <Pressable
          key={it.key}
          onPress={it.open}
          accessibilityRole="button"
          accessibilityLabel={`${it.title}, ${it.sub}`}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 56, paddingVertical: 8, paddingHorizontal: 2, opacity: pressed ? 0.55 : 1 })}
        >
          <View style={{ width: 14, alignItems: 'center' }}>
            <Dot kind={it.dot} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt size={15.5} weight="medium" lines={1}>
              {it.title}
            </Txt>
            <Txt size={13} color={c.muted} lines={1}>
              {it.sub}
            </Txt>
          </View>
        </Pressable>
      ))}
    </View>
  )
}
