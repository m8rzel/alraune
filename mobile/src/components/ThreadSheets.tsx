// Thread-Aktionen als Sheets: Modell und Aufwand wechseln (Harness des Threads, Modelle aus harness.list) und den
// Thread in ein anderes Projekt verschieben (gesperrte Ziele mit Grund ausgegraut).
import { useState } from 'react'
import { Alert, View } from 'react-native'
import type { HarnessInfo, Thread, ThreadMoveResult, ThreadMoveTarget } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { t } from '@/i18n'
import { effortLabel, HARNESS_EFFORTS, harnessMeta } from '@/lib/format'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'
import { useTheme } from '@/theme'
import { BottomSheet, SheetList } from './Sheet'
import { Button, Label, Loading, Notice, Txt } from './ui'

export function ModelSheet({ visible, onClose, macId, thread, transport, onDone }: { visible: boolean; onClose: () => void; macId: string; thread: Thread | undefined; transport: Transport | undefined; onDone?: () => void }) {
  const { c } = useTheme()
  const act = useAction()
  const harnesses = useMacData<HarnessInfo[]>(macId, 'harness', (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')
  const [model, setModel] = useState<string>('')
  const [effort, setEffort] = useState<string>('')
  const [busy, setBusy] = useState(false)

  // Beim Öffnen mit dem aktuellen Stand des Threads beginnen
  const [wasVisible, setWasVisible] = useState(false)
  if (visible !== wasVisible) {
    setWasVisible(visible)
    if (visible) {
      setModel(thread?.model ?? '')
      setEffort(thread?.effort ?? '')
    }
  }

  const h = harnesses.data?.find((x) => x.id === thread?.harness)
  const models = [...(h?.models ?? [])]
  if (thread?.model && !models.includes(thread.model)) models.unshift(thread.model)
  const efforts = thread ? HARNESS_EFFORTS[thread.harness] : []
  const changed = !!thread && (model !== (thread.model ?? '') || effort !== (thread.effort ?? ''))

  const apply = async () => {
    if (!thread || !transport) return
    setBusy(true)
    const ok = await act(() => transport.call('threads.setModel', thread.id, model || null, effort && efforts.includes(effort) ? effort : null))
    setBusy(false)
    if (ok) {
      onClose()
      onDone?.()
    }
  }

  return (
    <BottomSheet visible={visible} onClose={onClose} title={thread ? t('Model · {harness}', { harness: harnessMeta(thread.harness).label }) : t('Model')}>
      {harnesses.loading && !harnesses.data ? <Loading /> : null}
      {harnesses.error && !harnesses.data ? <Notice tone="error" text={harnesses.error} /> : null}
      {h || thread ? (
        <>
          <Label style={{ paddingHorizontal: 12, paddingTop: 4 }}>{t('Model')}</Label>
          <SheetList items={[{ id: '', label: t('Default'), subtitle: t('the harness chooses') }, ...models.map((m) => ({ id: m, label: m }))]} selected={model} onSelect={setModel} />
          {efforts.length ? (
            <>
              <Label style={{ paddingHorizontal: 12, paddingTop: 10 }}>{t('Effort')}</Label>
              <SheetList items={[{ id: '', label: t('Default') }, ...efforts.map((e) => ({ id: e, label: effortLabel(e) }))]} selected={effort} onSelect={setEffort} />
            </>
          ) : null}
          <View style={{ paddingHorizontal: 8, paddingTop: 12, gap: 8 }}>
            <Txt size={12.5} color={c.muted}>
              {t('Applies from the next message to the thread.')}
            </Txt>
            <Button title={t('Apply')} onPress={() => void apply()} busy={busy} disabled={!changed || !transport} style={{ borderRadius: 22 }} />
          </View>
        </>
      ) : null}
    </BottomSheet>
  )
}

export function MoveSheet({ visible, onClose, macId, threadId, transport, onMoved }: { visible: boolean; onClose: () => void; macId: string; threadId: string; transport: Transport | undefined; onMoved?: (r: ThreadMoveResult) => void }) {
  const { c } = useTheme()
  const act = useAction()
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

  const list = targets.data ?? []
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
        items={list.map((x) => ({ id: x.projectId, label: x.name, subtitle: x.note, disabledHint: x.blocked ?? undefined }))}
        onSelect={(id) => void move(id)}
      />
    </BottomSheet>
  )
}
