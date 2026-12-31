// Local notifications from the Macs' event stream: new open decision, thread done/failed/needs you, Runa needs you.
// Only works while the app is running (the long-poll loop only runs in the foreground). Real push notifications with the
// app closed would need APNs and a server.
import { useEffect, useRef } from 'react'
import { Platform } from 'react-native'
import { router, useRootNavigationState } from 'expo-router'
import * as Notifications from 'expo-notifications'
import { AndroidImportance } from 'expo-notifications'
import type { Project, Thread, ThreadStatus } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { useSettings } from '@/state/settings'
import type { MacEvent } from '@/state/remote'
import { t } from '@/i18n'
import { noticeQuestion } from './decisionCard'
import { diary } from './runa'

const CHANNEL = 'default'

/** Android: the channel has to exist before the system asks for permission and before anything is shown. */
async function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return
  await Notifications.setNotificationChannelAsync(CHANNEL, { name: t('Decisions and threads'), importance: AndroidImportance.HIGH })
}

export type NotificationPermission = 'granted' | 'denied' | 'undetermined'

interface NotificationTarget {
  macId: string
  projectId: string
  threadId: string | null
}

const supported = Platform.OS !== 'web'

if (supported) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
  })
}

export async function getNotificationPermission(): Promise<NotificationPermission> {
  if (!supported) return 'denied'
  try {
    const p = await Notifications.getPermissionsAsync()
    return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied'
  } catch {
    return 'undetermined'
  }
}

export async function requestNotificationPermission(): Promise<NotificationPermission> {
  if (!supported) return 'denied'
  await ensureChannel()
  const p = await Notifications.requestPermissionsAsync({ ios: { allowAlert: true, allowSound: true, allowBadge: false } })
  return p.granted ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied'
}

export async function presentNotification(title: string, body: string, target: NotificationTarget | null): Promise<void> {
  if (!supported) return
  await ensureChannel()
  await Notifications.scheduleNotificationAsync({
    content: { title, body, data: target ? { ...target } : {}, sound: true },
    trigger: Platform.OS === 'android' ? { channelId: CHANNEL } : null,
  })
}

/** Open the thread or project from a tapped notification. */
function openTarget(data: Record<string, unknown> | undefined) {
  const macId = typeof data?.macId === 'string' ? data.macId : undefined
  const threadId = typeof data?.threadId === 'string' ? data.threadId : null
  const projectId = typeof data?.projectId === 'string' ? data.projectId : undefined
  if (!macId) return
  if (threadId) router.push({ pathname: '/thread/[id]', params: { id: threadId, mac: macId } })
  else if (projectId) router.push({ pathname: '/project/[id]', params: { id: projectId, mac: macId } })
}

/** Notification title per new thread status, English source text for t(). */
const THREAD_NOTIFY: Partial<Record<ThreadStatus, string>> = {
  done: '{title} is done',
  review: '{title} is ready for review',
  needs_you: '{title} needs you',
  failed: '{title} failed',
}

interface Conn {
  mac: { id: string; name: string }
  transport: Transport
}

/**
 * Hooks into the event stream (subscribe from RemoteProvider). Remembers the thread statuses per Mac, so that only a change
 * to "done", "review", "needs you" or "failed" is reported – and every decision only once.
 */
export function useLocalNotifications(conns: Conn[], subscribe: (fn: (macId: string, e: MacEvent) => void) => () => void, multiMac: boolean) {
  const { settings } = useSettings()
  const settingsRef = useRef(settings)
  const connsRef = useRef(conns)
  const multiRef = useRef(multiMac)
  useEffect(() => {
    settingsRef.current = settings
    connsRef.current = conns
    multiRef.current = multiMac
  })

  // per Mac: thread status, reported decisions, project names
  const statuses = useRef(new Map<string, Map<string, ThreadStatus>>())
  const seenDecisions = useRef(new Set<string>())
  // Projects in which Runa was already waiting for the user
  const runaWaiting = useRef(new Map<string, Set<string>>())
  const projectNames = useRef(new Map<string, Map<string, string>>())

  useEffect(() => {
    if (!supported) return
    const statusMap = (macId: string) => {
      let m = statuses.current.get(macId)
      if (!m) statuses.current.set(macId, (m = new Map()))
      return m
    }
    const remember = (macId: string, projects: Project[]) => projectNames.current.set(macId, new Map(projects.map((p) => [p.id, p.name])))
    const projectName = (macId: string, id: string) => projectNames.current.get(macId)?.get(id) ?? ''
    const suffix = (c: Conn) => (multiRef.current ? ` · ${c.mac.name}` : '')

    // Record the state, so that on startup not everything finished is reported at once
    const prime = async (c: Conn) => {
      try {
        const projects = await c.transport.call('projects.list')
        remember(c.mac.id, projects)
        const lists = await Promise.all(projects.filter((p) => !p.archived).map((p) => c.transport.call('threads.list', p.id).catch(() => [] as Thread[])))
        const m = statusMap(c.mac.id)
        for (const list of lists) for (const th of list) m.set(th.id, th.status)
        // Older Macs do not know Runa
        await onRuna(c, false).catch(() => {})
      } catch {
        // Mac not reachable right now: try again at the next reset
      }
    }

    const onDecision = async (c: Conn, projectId: string, decisionId: string) => {
      const key = `${c.mac.id}:${decisionId}`
      if (seenDecisions.current.has(key)) return
      const list = await c.transport.call('decisions.list', projectId)
      const d = list.find((x) => x.id === decisionId)
      if (!d || d.status !== 'open') return
      seenDecisions.current.add(key)
      const where = projectName(c.mac.id, projectId)
      await presentNotification(`${where ? t('Decision in {project}', { project: where }) : t('Decision')}${suffix(c)}`, noticeQuestion(d), { macId: c.mac.id, projectId, threadId: d.threadId })
    }

    const onThread = async (c: Conn, projectId: string, threadId: string) => {
      const list = await c.transport.call('threads.list', projectId)
      const th = list.find((x) => x.id === threadId)
      if (!th) return
      const m = statusMap(c.mac.id)
      const prev = m.get(th.id)
      m.set(th.id, th.status)
      if (prev === th.status) return
      const what = THREAD_NOTIFY[th.status]
      if (!what) return
      const where = projectName(c.mac.id, projectId)
      await presentNotification(t(what, { title: th.title }), [where, th.stepText].filter(Boolean).join(' · ') + suffix(c), { macId: c.mac.id, projectId, threadId: th.id })
    }

    /** Runa needs the user in another project than before. The first look only records the state. */
    const onRuna = async (c: Conn, notify: boolean) => {
      const o = await c.transport.call('runa.overview')
      const before = runaWaiting.current.get(c.mac.id)
      const now = o.mandates.filter((m) => m.status === 'waiting')
      runaWaiting.current.set(c.mac.id, new Set(now.map((m) => m.projectId)))
      if (!before || !notify) return
      for (const m of now.filter((x) => !before.has(x.projectId)))
        await presentNotification(t('Runa needs you in “{name}”', { name: projectName(c.mac.id, m.projectId) }) + suffix(c), diary(m.note).head, { macId: c.mac.id, projectId: m.projectId, threadId: null })
    }

    // On startup or for new Macs record right away (the first reset can happen before the subscription)
    for (const c of conns) void prime(c)

    return subscribe((macId, e) => {
      const c = connsRef.current.find((x) => x.mac.id === macId)
      if (!c) return
      const s = settingsRef.current
      if (e.type === 'reset') void prime(c)
      else if (e.type === 'projects.changed') void c.transport.call('projects.list').then((p) => remember(macId, p), () => {})
      else if (e.type === 'decision.updated' && s.notifyDecisions) void onDecision(c, e.projectId, e.decisionId).catch(() => {})
      else if (e.type === 'runa.updated') void onRuna(c, s.notifyDecisions).catch(() => {})
      else if (e.type === 'thread.updated' && s.notifyThreads) void onThread(c, e.projectId, e.threadId).catch(() => {})
    })
  }, [subscribe, conns])

  // Tap: open the thread or project – also when the app was launched via the notification
  const navReady = !!useRootNavigationState()?.key
  const handled = useRef<string | null>(null)
  useEffect(() => {
    if (!supported || !navReady) return
    const open = (r: Notifications.NotificationResponse | null) => {
      if (!r || handled.current === r.notification.request.identifier) return
      handled.current = r.notification.request.identifier
      openTarget(r.notification.request.content.data)
    }
    open(Notifications.getLastNotificationResponse())
    const sub = Notifications.addNotificationResponseReceivedListener(open)
    return () => sub.remove()
  }, [navReady])
}
