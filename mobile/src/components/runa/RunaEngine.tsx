// Which harness and model Runa checks with, one choice per Mac. Null = another one than the one that did the work.
import type { HarnessInfo, RunaSettings } from '@/api/contract'
import { AUTO_ENGINE, EngineSheet, type Engine } from '@/components/EngineSheet'
import { t } from '@/i18n'
import { useAction } from '@/lib/useAction'
import { useMacData } from '@/state/data'

export const runaEngine = (s: RunaSettings | undefined): Engine => (s?.harness ? { harness: s.harness, model: s.model ?? null, effort: s.effort ?? null } : AUTO_ENGINE)

export function RunaEngineSheet({ visible, onClose, macId, settings, onDone }: { visible: boolean; onClose: () => void; macId: string | undefined; settings: RunaSettings | undefined; onDone?: () => void }) {
  const act = useAction()
  const { data, error, conn } = useMacData<HarnessInfo[]>(macId, 'harness', (tp) => tp.call('harness.list'), (e) => e.type === 'harness.updated')
  return (
    <EngineSheet
      visible={visible}
      onClose={onClose}
      title={t('Runa checks with')}
      note={t('Applies to all projects of this Mac, from her next look on.')}
      harnesses={data}
      error={error}
      value={runaEngine(settings)}
      auto={{ label: t('Automatic'), subtitle: t('another one than the one that did the work') }}
      modelLocked={settings && settings.model === undefined ? t('To choose the model, update Alraune on this Mac.') : null}
      onApply={async ({ harness, model, effort }) => {
        if (!conn) return false
        const ok = await act(() => conn.transport.call('runa.settings.save', { harness, model, effort }))
        if (ok) onDone?.()
        return ok
      }}
    />
  )
}
