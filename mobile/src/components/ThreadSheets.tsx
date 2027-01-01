// Sheets of a thread and a project: harness, account, model and effort (EngineSheet) and moving a thread to another
// project (locked targets greyed out with a reason).
import { Alert } from 'react-native'
import type { HarnessId, HarnessInfo, Thread, ThreadAccount, ThreadMoveResult, ThreadMoveTarget } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { getLocale, t } from '@/i18n'
import { inProjectOrder } from '@/lib/sidebar'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useSidebar } from '@/state/sidebar'
import { useTheme } from '@/theme'
import { EngineSheet, type Engine, type SwitchMode } from './EngineSheet'
import { ProjectIcon } from './ProjectIcon'
import { BottomSheet, SheetList } from './Sheet'
import { Loading, Notice, Txt } from './ui'

export interface PendingSwitch extends Engine {
  harness: HarnessId
  mode: SwitchMode
}

/** Another harness only takes over with the next message (`onPending`); model, effort and account of the current one are saved at once. */
export function ThreadEngineSheet({
  visible,
  onClose,
  macId,
  thread,
  transport,
  pending,
  onPending,
  onDone,
}: {
  visible: boolean
  onClose: () => void
  macId: string
  thread: Thread | undefined
  transport: Transport | undefined
  pending: PendingSwitch | null
  onPending: (p: PendingSwitch | null) => void
  onDone?: () => void
}) {
  const act = useAction()
  const id = thread?.id
  const harnesses = useMacData<HarnessInfo[]>(macId, 'harness', (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')
  // Asked again on every opening: the account can change on the Mac, and only newer Macs can switch the harness from here
  const more = useMacData<{ canSwitch: boolean; accounts: Partial<Record<HarnessId, ThreadAccount>> } | null>(
    macId,
    `engine:${id ?? ''}:${visible}`,
    async (tp) => {
      if (!id) return null
      const [status, accounts] = await Promise.all([tp.call('remote.status'), tp.call('accounts.thread', id).catch(() => ({}))])
      return { canSwitch: !!status.harnessSwitch, accounts }
    },
    () => false
  )
  const canSwitch = more.data?.canSwitch
  const tooOld = t('Update Alraune on this Mac to switch from here.')
  const accounts = more.data?.accounts ?? {}
  const ids = Object.fromEntries(Object.entries(accounts).map(([h, a]) => [h, a.accountId])) as Partial<Record<HarnessId, string>>
  if (!thread) return null
  const running = thread.status === 'running' || thread.status === 'queued'

  return (
    <EngineSheet
      visible={visible}
      onClose={onClose}
      title={t('Harness and model')}
      note={running ? t('Applies from the next message. Another harness ends the current run.') : t('Applies from the next message to the thread.')}
      harnesses={harnesses.data}
      error={harnesses.error}
      value={pending ?? thread}
      harnessLocked={canSwitch ? null : more.data ? tooOld : (more.error ?? t('loading …'))}
      accounts={{ ids, fixed: (h) => (accounts[h]?.source === 'project' ? t('Fixed in the project settings.') : canSwitch ? null : more.data ? tooOld : t('loading …')) }}
      current={thread}
      mode={pending?.mode}
      onApply={async ({ harness, model, effort, accountId, mode }) => {
        if (!transport || !harness) return false
        const ok = await act(async () => {
          if (accountId) await transport.call('accounts.setThread', thread.id, harness, accountId)
          if (harness === thread.harness) await transport.call('threads.setModel', thread.id, model, effort)
          else await transport.call('threads.setModel', thread.id, model, effort, harness)
        })
        if (!ok) return false
        onPending(harness === thread.harness ? null : { harness, model, effort, mode })
        onDone?.()
        return true
      }}
    />
  )
}

/** Harness, model and effort of a project's coordinator. */
export function CoordinatorEngineSheet({ visible, onClose, macId, projectId, value, onDone }: { visible: boolean; onClose: () => void; macId: string; projectId: string; value: Engine & { inherited: boolean }; onDone: () => void }) {
  const act = useAction()
  const harnesses = useMacData<HarnessInfo[]>(macId, `coordinator-harness:${visible}`, (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')
  const pins = useMacData(macId, `pins:${projectId}:${visible}`, async (tp) => {
    const [ids, status] = await Promise.all([tp.call('accounts.project', projectId), tp.call('remote.status')])
    return { ids, canChange: !!status.projectAccounts }
  }, (e) => e.type === 'harness.updated' || (e.type === 'project.updated' && e.projectId === projectId))
  const tp = harnesses.conn?.transport
  return (
    <EngineSheet
      visible={visible}
      onClose={onClose}
      title={t('Coordinator')}
      note={[value.inherited ? t('Follows the default from the settings on the Mac.') : null, t('The chat stays, another harness gets its history. Threads have their own choice.')].filter(Boolean).join(' ')}
      harnesses={harnesses.data}
      error={harnesses.error ?? pins.error}
      value={value}
      applyDisabled={pins.loading || !!pins.error || !pins.data}
      accounts={{
        ids: pins.data?.ids ?? {},
        fixed: () => pins.loading ? t('loading …') : pins.error ?? (!pins.data?.canChange ? t('Update Alraune on this Mac to switch from here.') : null),
        note: t('With a fixed account, the coordinator and all threads of this project use only that one.'),
      }}
      onApply={async ({ harness, model, effort, accountId }) => {
        if (!tp || !harness) return false
        const ok = await act(async () => {
          if (accountId) await tp.call('accounts.setProject', projectId, harness, accountId)
          // An account-only change must keep an inherited coordinator choice inherited.
          try {
            if (harness !== value.harness || model !== value.model || effort !== value.effort)
              await tp.call('coordinator.set', projectId, { harness, model, effort })
          } catch (error) {
            if (accountId) await tp.call('accounts.setProject', projectId, harness, pins.data?.ids[harness] ?? null)
            throw error
          }
        })
        await pins.reload()
        if (ok) onDone()
        return ok
      }}
    />
  )
}

export function MoveSheet({ visible, onClose, macId, threadId, transport, onMoved }: { visible: boolean; onClose: () => void; macId: string; threadId: string; transport: Transport | undefined; onMoved?: (r: ThreadMoveResult) => void }) {
  const { c } = useTheme()
  const act = useAction()
  const { macs } = useSidebar()
  const targets = useMacData<ThreadMoveTarget[]>(macId, `move:${threadId}:${visible}`, (tp) => (visible ? tp.call('threads.moveTargets', threadId) : Promise.resolve([])), () => false)

  const move = async (projectId: string) => {
    if (!transport) return
    const name = targets.data?.find((x) => x.projectId === projectId)?.name ?? t('the project')
    const result: { r: ThreadMoveResult | null } = { r: null }
    const ok = await act(
      async () => {
        result.r = await transport.call('threads.move', threadId, projectId)
      },
      { confirm: t('Move thread') }
    )
    if (!ok || !result.r) return
    onClose()
    onMoved?.(result.r)
    if (result.r.notes.length) Alert.alert(t('Moved to “{name}”', { name }), result.r.notes.join('\n'))
  }

  const list = inProjectOrder(macs, targets.data ?? [], (x) => x.projectId, getLocale())
  const own = macs.find((m) => m.macId === macId)?.projects
  const colorOf = (id: string) => own?.find((p) => p.id === id)?.color
  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('Move to another project')}>
      {targets.loading && !targets.data?.length ? <Loading /> : null}
      {targets.error ? <Notice tone="error" text={targets.error} /> : null}
      {!targets.loading && !targets.error && !list.length ? (
        <Txt size={14} color={c.muted} style={{ textAlign: 'center', paddingVertical: 20 }}>
          {t('No other project on this Mac.')}
        </Txt>
      ) : null}
      <SheetList
        items={list.map((x) => ({ id: x.projectId, label: x.name, left: <ProjectIcon macId={macId} id={x.projectId} name={x.name} color={colorOf(x.projectId)} size={28} />, subtitle: x.note, disabledHint: x.blocked ?? undefined }))}
        onSelect={(id) => void move(id)}
      />
    </BottomSheet>
  )
}
