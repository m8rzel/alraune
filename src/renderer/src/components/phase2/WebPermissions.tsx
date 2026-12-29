// Browser tools of the agents: opening websites and submitting forms, each "ask" or "allow".
// Used globally (Settings → Permissions) and per project (then with "Like global").
import { PRODUCT_NAME } from '@shared/brand'
import type { PermissionLevel, WebPolicy } from '@shared/api/phase2'
import { t } from '@shared/i18n'
import { cx } from '../../lib/format'
import { Radio, RadioGroup } from '../controls'

type Key = 'websites' | 'webForms'
type Values = { [K in Key]?: WebPolicy | null }

/** inherit = the global values, only per project; level = the level that applies here. */
export function WebPermissions({ value, inherit, level, onSave }: { value: Values; inherit?: Values; level: PermissionLevel | null; onSave: (patch: Values) => void }) {
  const free = level === 'free'
  const groups: { key: Key; title: string; hint: string; labels: Record<WebPolicy, string> }[] = [
    {
      key: 'websites',
      title: t('Open and view websites'),
      hint: t('With “Chrome with {product} profile” or “My Chrome” you may be signed in to websites: agents then see them as you do.', { product: PRODUCT_NAME }),
      labels: { ask: t('Ask every time'), allow: t('Allow all websites') }
    },
    {
      key: 'webForms',
      title: t('Submit forms and fill in sign-in forms'),
      hint: t('Separate from opening. Agents never type into password and payment fields.'),
      labels: { ask: t('Ask every time'), allow: t('Allow without asking') }
    }
  ]
  return (
    <div className="flex flex-col gap-3" data-testid="web-permissions">
      {free && <span className="text-[12px] text-muted">{t('In “Unrestricted” websites open and forms are submitted without asking – this choice only applies again in the other levels.')}</span>}
      {groups.map((g) => {
        const current = value[g.key] ?? null
        const global = inherit?.[g.key]
        const items: { id: WebPolicy | null; label: string }[] = [
          ...(global ? [{ id: null, label: t('Like global ({value})', { value: g.labels[global] }) }] : []),
          { id: 'ask', label: g.labels.ask },
          { id: 'allow', label: g.labels.allow }
        ]
        return (
          <div key={g.key} className={cx('flex flex-col gap-1', free && 'opacity-55')}>
            <span className="text-[13.5px] font-medium">{g.title}</span>
            <RadioGroup label={g.title} className="flex flex-wrap gap-x-5 gap-y-1.5">
              {items.map((o) => (
                <label key={o.id ?? 'inherit'} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
                  <Radio checked={current === o.id} onSelect={() => current !== o.id && onSave({ [g.key]: o.id })} label={o.label} />
                  {o.label}
                </label>
              ))}
            </RadioGroup>
            <span className="text-[12px] text-muted">{g.hint}</span>
          </div>
        )
      })}
      <span className="text-[12px] text-muted">{t('A website you deny only opens in that thread once you allow it yourself. Network “Deny” always takes precedence.')}</span>
    </div>
  )
}
