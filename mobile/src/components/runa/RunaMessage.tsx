// Runa's message in the project chat: lilac bubble with her opinion, objections with evidence and what can follow from it.
import { useState } from 'react'
import { View } from 'react-native'
import { router } from 'expo-router'
import { Check, CornerDownRight } from 'lucide-react-native'
import type { Message, RunaMessageMeta, RunaOverview } from '@/api/contract'
import type { Transport } from '@/api/transport'
import { t } from '@/i18n'
import { quickMandate, roleInfo } from '@/lib/runa'
import { useAction } from '@/lib/useAction'
import { useTheme } from '@/theme'
import { Markdown } from '../Markdown'
import { Button, Display, Txt } from '../ui'
import { RunaBadge } from './RunaFigure'

/** `runa`: her state on this Mac; without it (older Mac, locked project) the message has no buttons. */
export function RunaMessage({ m, meta, runa, transport, macId, onLink }: { m: Message; meta: RunaMessageMeta; runa?: RunaOverview | null; transport?: Transport; macId: string; onLink: (href: string) => void }) {
  const { c } = useTheme()
  const act = useAction()
  const [busy, setBusy] = useState<string | null>(null)
  const on = !!runa && !!transport
  const mandate = runa?.mandates.find((x) => x.projectId === m.projectId)
  const canHand = on && !meta.handedOver && (!!meta.toCoordinator || meta.objections.some((o) => !o.withdrawn))
  const canStay = on && meta.called && (!mandate || mandate.status === 'paused') && meta.verdict !== 'reached'
  const run = async (id: string, fn: (tp: Transport) => Promise<unknown>) => {
    if (!transport) return
    setBusy(id)
    await act(() => fn(transport))
    setBusy(null)
  }
  const stay = (tp: Transport) =>
    tp.call('runa.brief', m.projectId).then((b): unknown => {
      if (b.goal) return tp.call('runa.mandate.save', quickMandate(m.projectId, b.goal))
      // Without a goal she does not know when to stop: ask for it in the form
      router.push({ pathname: '/runa-task', params: { mac: macId, project: m.projectId } })
      return null
    })
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
      <RunaBadge size={36} mood={meta.verdict === 'back' ? 'challenge' : meta.verdict === 'reached' ? 'happy' : undefined} />
      <View style={{ flex: 1, minWidth: 0, gap: 10, paddingHorizontal: 14, paddingVertical: 12, borderRadius: 18, borderTopLeftRadius: 4, backgroundColor: c.runa }}>
        <Txt size={12} weight="semibold" color={c.runaInk}>
          {meta.role ? t('Runa as {role}', { role: roleInfo(meta.role).name }) : 'Runa'}
        </Txt>
        {meta.headline ? (
          <Display size={19} weight="semibold" style={{ lineHeight: 25, letterSpacing: -0.2 }}>
            {meta.headline}
          </Display>
        ) : null}
        {meta.text ? <Markdown text={meta.text} onLink={onLink} /> : null}
        {meta.objections.map((o, i) => (
          <View key={i} style={{ flexDirection: 'row', gap: 10, padding: 12, borderRadius: 12, backgroundColor: c.pop }}>
            <Txt size={15} weight="bold" color={c.runaInk}>
              {String(i + 1)}
            </Txt>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
              <Txt size={14.5} style={{ lineHeight: 20 }}>
                {o.text}
              </Txt>
              {o.evidence ? (
                <Txt size={12.5} color={c.muted}>
                  {o.evidence}
                </Txt>
              ) : null}
              {o.withdrawn ? (
                <Mark text={t('I take it back')} color={c.ok} bg={c.okBg} />
              ) : meta.handedOver ? (
                <Mark text={t('Goes back')} color={c.danger} bg={c.dangerBg} />
              ) : null}
            </View>
          </View>
        ))}
        {meta.goalProposal ? (
          <View style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: c.pop }}>
            <Txt size={12.5} color={c.muted}>
              {t('Suggested goal for the project')}
            </Txt>
            <Txt size={14.5} style={{ lineHeight: 21 }}>
              {meta.goalProposal}
            </Txt>
            {meta.goalSaved ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Check size={14} color={c.muted} strokeWidth={2} />
                <Txt size={12.5} color={c.muted}>
                  {t('Saved as the goal')}
                </Txt>
              </View>
            ) : on ? (
              <Button title={t('Save as goal')} variant="sec" height={38} busy={busy === 'goal'} onPress={() => void run('goal', (tp) => tp.call('runa.acceptGoal', m.id))} style={{ alignSelf: 'flex-start' }} />
            ) : null}
          </View>
        ) : null}
        {meta.handedOver ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <CornerDownRight size={13} color={c.muted} strokeWidth={1.8} />
            <Txt size={12.5} color={c.muted}>
              {t('Passed on to the coordinator')}
            </Txt>
          </View>
        ) : null}
        {canHand ? <Button title={t('Give it to the coordinator')} busy={busy === 'hand'} onPress={() => void run('hand', (tp) => tp.call('runa.handOver', m.id))} /> : null}
        {canStay ? (
          <Button title={t('Stay with it until the goal is reached')} variant={canHand ? 'ghost' : 'pri'} busy={busy === 'stay'} onPress={() => void run('stay', stay)} style={{ height: undefined, minHeight: 44, paddingVertical: 8 }} />
        ) : null}
      </View>
    </View>
  )
}

function Mark({ text, color, bg }: { text: string; color: string; bg: string }) {
  return (
    <View style={{ alignSelf: 'flex-start', marginTop: 3, paddingHorizontal: 8, paddingVertical: 3, borderRadius: 7, backgroundColor: bg }}>
      <Txt size={12} weight="semibold" color={color}>
        {text}
      </Txt>
    </View>
  )
}
