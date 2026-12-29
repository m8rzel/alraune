// Simulator tools of the agents: operating iPhone simulators and Android emulators, "ask" or "allow".
// Used globally (Settings → Permissions) and per project (then with "Like global").
import { PRODUCT_NAME } from '@shared/brand'
import type { PermissionLevel, WebPolicy } from '@shared/api/phase2'
import { t } from '@shared/i18n'
import { PolicyChoice } from './PolicyChoice'

type Values = { simulators?: WebPolicy | null }

/** inherit = the global value, only per project; level = the level that applies here. */
export function SimulatorPermissions({ value, inherit, level, onSave }: { value: Values; inherit?: Values; level: PermissionLevel | null; onSave: (patch: Values) => void }) {
  const free = level === 'free'
  return (
    <div className="flex flex-col gap-3" data-testid="simulator-permissions">
      {free && <span className="text-[12px] text-muted">{t('In “Unrestricted” simulators are operated without asking – this choice only applies again in the other levels.')}</span>}
      <PolicyChoice
        title={t('iPhone simulator and Android emulator')}
        hint={t('Screenshots and texts from the screen go to the provider of the model you chose and stay in the history of the thread.')}
        labels={{ ask: t('Ask every time'), allow: t('Always allow') }}
        value={value.simulators ?? null}
        inherit={inherit?.simulators}
        dimmed={free}
        onPick={(v) => onSave({ simulators: v })}
      />
      <span className="text-[12px] text-muted">{t('Devices you started outside {product} always ask and are never shut down. Agents never type into password fields. Real devices are not affected.', { product: PRODUCT_NAME })}</span>
    </div>
  )
}
