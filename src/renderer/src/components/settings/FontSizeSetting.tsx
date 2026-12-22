// Settings → General → Font size: text and sidebar separately, in 1 px steps. Applies immediately;
// the label of each line is shown in the chosen size as a preview.
import { Minus, Plus, RotateCcw } from 'lucide-react'
import { t } from '@shared/i18n'
import { useFontSize } from '../../lib/fontSize'
import { FONT_SIZES, type FontSizeKind } from '../../lib/prefs'
import { IconButton } from '../ui'

function SizeRow({ kind, name, hint }: { kind: FontSizeKind; name: string; hint: string }) {
  const [size, setSize] = useFontSize(kind)
  const f = FONT_SIZES[kind]
  return (
    <div className="flex min-h-[44px] items-center gap-3" role="group" aria-label={name}>
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="truncate" style={{ fontSize: size }}>
          {name}
        </span>
        <span className="text-[13px] text-muted">{hint}</span>
      </div>
      {size !== f.default && (
        <IconButton label={t('Reset: {name}', { name })} onClick={() => setSize(f.default)}>
          <RotateCcw size={14} />
        </IconButton>
      )}
      <div className="flex flex-none items-center rounded-[9px] border border-line3">
        <IconButton label={t('Smaller: {name}', { name })} disabled={size <= f.min} onClick={() => setSize(size - 1)}>
          <Minus size={14} />
        </IconButton>
        <span className="w-12 text-center text-[13px] tabular-nums" aria-live="polite">
          {size} px
        </span>
        <IconButton label={t('Larger: {name}', { name })} disabled={size >= f.max} onClick={() => setSize(size + 1)}>
          <Plus size={14} />
        </IconButton>
      </div>
    </div>
  )
}

export function FontSizeSetting() {
  return (
    <div className="flex max-w-[460px] flex-col gap-3">
      <SizeRow kind="read" name={t('Text')} hint={t('Messages, input field and documents')} />
      <SizeRow kind="side" name={t('Sidebar')} hint={t('Projects, chats and navigation')} />
    </div>
  )
}
