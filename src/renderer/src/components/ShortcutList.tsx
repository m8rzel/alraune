// Anzeige der zentralen Kürzel-Tabelle, gruppiert (Hilfe-Dialog ⌘/ und Einstellungen › Tastaturkürzel).
import { keyLabel, keysOf, SHORTCUT_GROUPS, SHORTCUTS } from '../lib/shortcuts'
import { t } from '@shared/i18n'

export function ShortcutList() {
  return (
    <div className="flex flex-col gap-4" data-testid="shortcut-list">
      {SHORTCUT_GROUPS.map((g) => (
        <section key={g} className="flex flex-col">
          <h3 className="m-0 pb-1 text-[11px] font-medium tracking-[0.04em] text-faint uppercase">{g}</h3>
          {SHORTCUTS.filter((x) => x.group === g).map((x) => (
            <div key={x.id} className="flex items-center gap-3 border-b border-line-soft py-2 text-[14px] last:border-0">
              <span className="flex-1 text-text2">{x.label}</span>
              <kbd className="flex-none rounded-md border border-line2 bg-raised px-1.5 py-0.5 font-sans text-xs text-ink">{keyLabel(x.keys)}</kbd>
            </div>
          ))}
        </section>
      ))}
      <p className="m-0 text-xs text-muted">{t('When the terminal has focus, it keeps {escape}, {search} and {new}. Ctrl combinations stay free everywhere.', { escape: keysOf('escape'), search: keysOf('search'), new: keysOf('new') })}</p>
    </div>
  )
}
