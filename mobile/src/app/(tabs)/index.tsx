// Home as a calm page like in the Claude iOS app: large greeting, below it the input field to the coordinator,
// then plain lists "Needs you" and "Running now" across all Macs.
import { useState, type ReactNode } from 'react'
import { Pressable, View } from 'react-native'
import { router } from 'expo-router'
import { MessageCircle } from 'lucide-react-native'
import { INBOX_LABEL, INBOX_PROJECT_ID, THREAD_STATUS_LABELS, type Decision, type HarnessInfo, type Project, type RemoteStatus, type Thread } from '@/api/contract'
import { Composer } from '@/components/Composer'
import { ConnectGuide } from '@/components/ConnectGuide'
import { AUTO_ENGINE, engineLong, engineShort, EngineSheet, type Engine } from '@/components/EngineSheet'
import { ProjectIcon } from '@/components/ProjectIcon'
import { Header, Screen } from '@/components/Screen'
import { SheetList } from '@/components/Sheet'
import { Display, Dot, HarnessBadge, Label, Txt } from '@/components/ui'
import { greeting, needsYou, relTime, threadDot, type DotKind } from '@/lib/format'
import { useStableOrder } from '@/lib/stableOrder'
import { useAction } from '@/lib/useAction'
import { mergeProjects, type ProjectRef } from '@/state/aggregate'
import { useMacData, useMacsData } from '@/state/data'
import { useRemote } from '@/state/remote'
import { useSettings } from '@/state/settings'
import { useTheme } from '@/theme'
import { t } from '@/i18n'

interface Item {
  key: string
  icon: ReactNode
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
  const [chosen, setChosen] = useState<string | null>(null)
  const [picked, setPicked] = useState<{ target: string; engine: Engine } | null>(null)
  const [engineSheet, setEngineSheet] = useState(false)

  const projects = useMacsData<Project[]>('home-projects', (tp) => tp.call('projects.list'), (e) => e.type === 'projects.changed' || e.type === 'project.updated')
  const status = useMacsData<RemoteStatus>('home-status', (tp) => tp.call('remote.status'), (e) => e.type === 'thread.updated' || e.type === 'projects.changed')
  const decisions = useMacsData<{ decision: Decision; project: string }[]>(
    'home-decisions',
    async (tp) => {
      const ps = (await tp.call('projects.list')).filter((p) => !p.archived && !p.lockedByDevice)
      const lists = await Promise.all(ps.map(async (p) => (await tp.call('decisions.list', p.id)).map((d) => ({ decision: d, project: p.name }))))
      return lists.flat().filter((x) => x.decision.status === 'open')
    },
    (e) => e.type === 'decision.updated' || e.type === 'projects.changed'
  )

  const refs = mergeProjects(projects.results)
  const projectName = (macId: string, id: string) =>
    id === INBOX_PROJECT_ID ? t(INBOX_LABEL) : (projects.results.find((r) => r.conn.mac.id === macId)?.data?.find((p) => p.id === id)?.name ?? '')
  const iconOf = (macId: string, id: string, th?: Thread) => {
    if (id === INBOX_PROJECT_ID && th) return <HarnessBadge harness={th.harness} size={28} />
    const p = projects.results.find((r) => r.conn.mac.id === macId)?.data?.find((x) => x.id === id)
    return p ? <ProjectIcon macId={macId} id={id} name={p.name} color={p.color} size={28} /> : <View style={{ width: 28 }} />
  }
  const openThread = (th: Thread, macId: string) => router.push({ pathname: '/thread/[id]', params: { id: th.id, mac: macId } })

  // A question with a card is already listed as a decision, so its thread is not listed a second time
  const asked = new Set(decisions.results.flatMap((r) => (r.data ?? []).map((x) => `${r.conn.mac.id}:${x.decision.threadId}`)))
  const waiting: Item[] = [
    ...decisions.results.flatMap((r) =>
      (r.data ?? []).map((x) => ({
        key: `d:${r.conn.mac.id}:${x.decision.id}`,
        icon: iconOf(r.conn.mac.id, x.decision.projectId),
        dot: 'wait' as const,
        title: x.decision.question,
        sub: [x.project, r.conn.mac.name].join(' · '),
        open: () => router.push({ pathname: '/project/[id]', params: { id: x.decision.projectId, mac: r.conn.mac.id } }),
      }))
    ),
    ...status.results.flatMap((r) =>
      (r.data?.activeThreads ?? [])
        .filter((th) => needsYou(th.status) && !asked.has(`${r.conn.mac.id}:${th.id}`))
        .map((th) => ({
          key: `t:${r.conn.mac.id}:${th.id}`,
          icon: iconOf(r.conn.mac.id, th.projectId, th),
          dot: threadDot(th),
          title: th.title,
          sub: [projectName(r.conn.mac.id, th.projectId), r.conn.mac.name].filter(Boolean).join(' · '),
          open: () => openThread(th, r.conn.mac.id),
        }))
    ),
  ]

  const running: Item[] = useStableOrder<Item>(
    status.results.flatMap((r) =>
      (r.data?.activeThreads ?? [])
        .filter((th) => th.status === 'running' || th.status === 'queued')
        .map((th) => ({
          key: `r:${r.conn.mac.id}:${th.id}`,
          icon: iconOf(r.conn.mac.id, th.projectId, th),
          dot: threadDot(th),
          title: th.title,
          sub: [projectName(r.conn.mac.id, th.projectId), r.conn.mac.name, th.status === 'queued' ? t(THREAD_STATUS_LABELS.queued) : relTime(th.createdAt)].filter(Boolean).join(' · '),
          open: () => openThread(th, r.conn.mac.id),
        }))
    ),
    (x) => x.key,
    () => true
  )
  const offline = conns.filter((x) => x.state === 'offline')

  // Without a choice the message goes as a new chat without a project to the first reachable Mac, as on the desktop
  const onlineMacs = conns.filter((x) => x.state !== 'offline')
  const inboxKey = (macId: string) => `${macId}:inbox`
  const project: ProjectRef | undefined = refs.find((p) => `${p.macId}:${p.project.id}` === chosen)
  const inboxMac = project ? undefined : (onlineMacs.find((x) => inboxKey(x.mac.id) === chosen) ?? onlineMacs[0])
  // Harness and model belong to the target; without a choice the coordinator or, without a project, the routing decides
  const target = project ? `${project.macId}:${project.project.id}` : inboxMac ? inboxKey(inboxMac.mac.id) : null
  const targetMac = project?.macId ?? inboxMac?.mac.id
  const harnesses = useMacData<HarnessInfo[]>(targetMac, 'harness', (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')
  const engine = picked && picked.target === target ? picked.engine : AUTO_ENGINE
  const auto = project ? t('Coordinator') : t('Automatic')
  const send = async (text: string) => {
    if (project && !engine.harness) {
      const tr = conns.find((x) => x.mac.id === project.macId)?.transport
      if (!tr) return false
      const ok = await act(() => tr.call('chat.send', project.project.id, text))
      if (ok) router.push({ pathname: '/project/[id]', params: { id: project.project.id, mac: project.macId } })
      return ok
    }
    const tr = conns.find((x) => x.mac.id === targetMac)?.transport
    if (!tr || !targetMac) return false
    const started: { id: string | null } = { id: null }
    const ok = await act(async () => {
      const projectId = project?.project.id ?? (await tr.call('inbox.ensure')).id
      const { harness, model, effort } = engine
      const th = await tr.call('threads.start', { projectId, title: chatTitle(text), prompt: text, ...(harness ? { harness, ...(model ? { model } : {}), ...(effort ? { effort } : {}) } : {}) })
      started.id = th.id
    })
    if (ok && started.id) router.push({ pathname: '/thread/[id]', params: { id: started.id, mac: targetMac } })
    return ok
  }
  // Attachments go to the target's Mac; without a project with projectId null
  const projectConn = project ? conns.find((x) => x.mac.id === project.macId) : undefined
  const attachTarget = project
    ? projectConn && !project.project.lockedByDevice
      ? { key: `${project.macId}:${project.project.id}`, transport: projectConn.transport, projectId: project.project.id }
      : null
    : inboxMac
      ? { key: `${inboxMac.mac.id}:inbox`, transport: inboxMac.transport, projectId: null }
      : null
  const context = project
    ? [project.project.name, project.deviceName].join(' · ')
    : inboxMac
      ? [t(INBOX_LABEL), inboxMac.mac.name].join(' · ')
      : projects.loading
        ? null
        : t('No Mac reachable')

  return (
    <Screen header={<Header nav="menu" />} gap={0}>
      <Display size={32} style={{ paddingTop: 28, paddingBottom: 22, paddingHorizontal: 2 }}>
        {greeting(settings.userName)}
      </Display>

      <Composer
        inline
        minLines={2}
        placeholder={t('What should Alraune do?')}
        onSend={send}
        draftKey="home"
        context={context}
        attach={attachTarget}
        engine={target ? { harness: engine.harness, label: engineShort(engine, auto), full: engineLong(engine, auto), onPress: () => setEngineSheet(true) } : null}
        plusTitle={t('Where should the message go?')}
        plusExtra={(close) => (
          <>
            <Label style={{ paddingHorizontal: 12, paddingTop: 10, paddingBottom: 2 }}>{t('Target')}</Label>
            <SheetList
              items={[
                ...onlineMacs.map((x) => ({ id: inboxKey(x.mac.id), label: t(INBOX_LABEL), left: <MessageCircle size={20} color={c.muted} strokeWidth={1.8} style={{ marginHorizontal: 4 }} />, subtitle: t('New chat · {mac}', { mac: x.mac.name }) })),
                ...refs.map((p) => ({
                  id: `${p.macId}:${p.project.id}`,
                  label: p.project.name,
                  left: <ProjectIcon macId={p.macId} id={p.project.id} name={p.project.name} color={p.project.color} size={28} />,
                  subtitle: p.project.lockedByDevice ? undefined : p.deviceName,
                  disabledHint: p.project.lockedByDevice ? t('running on {device}', { device: p.project.lockedByDevice }) : undefined,
                })),
              ]}
              selected={project ? `${project.macId}:${project.project.id}` : inboxMac ? inboxKey(inboxMac.mac.id) : null}
              onSelect={(id) => {
                setChosen(id)
                close()
              }}
            />
            <Txt size={12.5} color={c.muted} style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: 4 }}>
              {t('Without a project, a new chat starts. Attachments go to the chosen Mac.')}
            </Txt>
          </>
        )}
      />

      <EngineSheet
        visible={engineSheet}
        onClose={() => setEngineSheet(false)}
        title={t('Harness and model')}
        note={project ? t('With a fixed harness, a new thread starts in {name}.', { name: project.project.name }) : null}
        harnesses={harnesses.data}
        error={harnesses.error}
        value={engine}
        auto={project ? { label: t('Coordinator'), subtitle: t('plans and hands tasks to threads') } : { label: t('Automatic'), subtitle: t('the Mac picks what fits the task') }}
        onApply={async ({ harness, model, effort }) => {
          if (target) setPicked({ target, engine: { harness, model, effort } })
          return true
        }}
      />

      {demo ? (
        <Pressable onPress={() => router.push('/add-mac')} accessibilityRole="link" accessibilityLabel={t('Demo mode with sample data. Add a Mac')} style={{ paddingTop: 12, alignSelf: 'center' }}>
          <Txt size={12.5} color={c.muted} lines={1}>
            {`${t('Demo mode with sample data')} · `}
            <Txt size={12.5} color={c.link}>
              {t('Add a Mac')}
            </Txt>
          </Txt>
        </Pressable>
      ) : null}
      {/* No Mac answers at all: show steps instead of just "unreachable" (usually Tailscale is missing on the iPhone).
          If a Mac answers with an error (403, 503 …), the red line with its message stays. */}
      {!demo && conns.length > 0 && offline.length === conns.length && offline.every((o) => o.unreachable) ? (
        <ConnectGuide macNames={offline.map((o) => o.mac.name)} error={offline[0]?.error} />
      ) : !demo && offline.length ? (
        <Txt size={12.5} color={c.danger} lines={3} style={{ paddingTop: 12, textAlign: 'center' }}>
          {offline.length === 1 && !offline[0].unreachable && offline[0].error
            ? `${offline[0].mac.name}: ${offline[0].error}`
            : t('{names} unreachable', { names: offline.map((o) => o.mac.name).join(', ') })}
        </Txt>
      ) : null}

      {waiting.length ? <PlainList title={t('Needs you')} items={waiting} /> : null}
      {running.length ? <PlainList title={t('Running now')} items={running} /> : null}
      {!waiting.length && !running.length && !status.loading ? (
        <Txt size={14} color={c.muted} style={{ paddingTop: 32, textAlign: 'center' }}>
          {t('Nothing is waiting for you, nothing is running.')}
        </Txt>
      ) : null}

    </Screen>
  )
}

/** Title for a new chat: first line, shortened. */
function chatTitle(text: string): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 60 ? `${line.slice(0, 57).trimEnd()} …` : line
}

/** Plain list without card surfaces: icon of the project, title, below it small project · Mac, dot on the right. */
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
          {it.icon}
          <View style={{ flex: 1, minWidth: 0 }}>
            <Txt size={15.5} weight="medium" lines={1}>
              {it.title}
            </Txt>
            <Txt size={13} color={c.muted} lines={1}>
              {it.sub}
            </Txt>
          </View>
          <Dot kind={it.dot} />
        </Pressable>
      ))}
    </View>
  )
}
