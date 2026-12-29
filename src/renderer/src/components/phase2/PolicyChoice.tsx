// One "ask or allow" choice of the permissions (websites, forms, simulators), globally or per project.
import type { WebPolicy } from '@shared/api/phase2'
import { t } from '@shared/i18n'
import { cx } from '../../lib/format'
import { Radio, RadioGroup } from '../controls'

/** inherit = the global value, only per project (then with "Like global"); dimmed = the level decides, not this choice. */
export function PolicyChoice({ title, hint, labels, value, inherit, dimmed, onPick }: { title: string; hint: string; labels: Record<WebPolicy, string>; value: WebPolicy | null; inherit?: WebPolicy | null; dimmed: boolean; onPick: (v: WebPolicy | null) => void }) {
  const items: { id: WebPolicy | null; label: string }[] = [
    ...(inherit ? [{ id: null, label: t('Like global ({value})', { value: labels[inherit] }) }] : []),
    { id: 'ask', label: labels.ask },
    { id: 'allow', label: labels.allow }
  ]
  return (
    <div className={cx('flex flex-col gap-1', dimmed && 'opacity-55')}>
      <span className="text-[13.5px] font-medium">{title}</span>
      <RadioGroup label={title} className="flex flex-wrap gap-x-5 gap-y-1.5">
        {items.map((o) => (
          <label key={o.id ?? 'inherit'} className="flex cursor-pointer items-center gap-2 text-[13.5px]">
            <Radio checked={value === o.id} onSelect={() => value !== o.id && onPick(o.id)} label={o.label} />
            {o.label}
          </label>
        ))}
      </RadioGroup>
      <span className="text-[12px] text-muted">{hint}</span>
    </div>
  )
}
