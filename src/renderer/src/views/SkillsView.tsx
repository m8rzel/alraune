// Skills: instructions (folders with SKILL.md) that every harness gets – Claude Code loads them natively, the others read
// them on demand via an overview in the system context. Import from the CLIs' skill folders, create your own.
import { useEffect, useState } from 'react'
import { BookOpen, ChevronDown, Download, Pencil, Plus, X } from 'lucide-react'
import { SKILL_NAME_RE as NAME_RE, type SkillView as Skill } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { HarnessLogo } from '../components/HarnessLogo'
import { MenuButton } from '../components/Menu'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch, textareaCls } from '../components/ui'
import { Checkbox, confirmDialog } from '../components/controls'
import { act, invoke, useApi } from '../lib/api'
import { cx, tokenText } from '../lib/format'
import { toast } from '../lib/toast'
import { SourcesSection } from '../components/hub/SourcesSection'
import { PRODUCT_NAME } from '@shared/brand'
import { t, tn } from '@shared/i18n'


function SkillDialog({ name, onClose, onSaved }: { name: string | null; onClose: () => void; onSaved: (s: Skill) => void }) {
  const [loaded, setLoaded] = useState(name === null)
  const [draft, setDraft] = useState({ name: '', description: '', body: '' })
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!name) return
    void invoke('hub.skills.get', name)
      .then((s) => {
        setDraft({ name: s.name, description: s.description, body: s.body })
        setLoaded(true)
      })
      .catch(() => onClose())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name])
  const nameOk = NAME_RE.test(draft.name)
  const save = async () => {
    setBusy(true)
    const r = await act('hub.skills.save', { ...draft, ...(name ? { originalName: name } : {}) })
    setBusy(false)
    if (r) onSaved(r)
  }
  return (
    <Modal
      title={name ? t('Edit skill “{name}”', { name }) : t('New skill')}
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || !loaded || !nameOk || !draft.description.trim()} onClick={() => void save()}>
            {busy ? <Spinner /> : null} {t('Save')}
          </Button>
        </>
      }
    >
      {!loaded ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-3">
          <Field label={t('Name')} hint={draft.name && !nameOk ? <span className="text-danger">{t('Only lowercase letters, digits and hyphens')}</span> : t('e.g. release-notes')}>
            <input className={inputCls} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value.trim() })} placeholder="release-notes" />
          </Field>
          <Field label={t('When to use?')} hint={t('The harness always sees only the name and this description and decides from them whether to open the skill.')}>
            <textarea className={textareaCls} rows={3} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder={t('Writes release notes from the commits since the last tag. Use when …')} />
          </Field>
          <Field label={t('Instructions (Markdown)')}>
            <textarea className={cx(textareaCls, 'font-mono text-[13px]')} rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder={t('# Release notes\n\n1. …')} />
          </Field>
        </div>
      )}
    </Modal>
  )
}

function ImportSkillsDialog({ onClose, onDone }: { onClose: () => void; onDone: (n: number) => void }) {
  const scan = useApi('hub.skills.scan', [])
  const items = scan.data ?? []
  const [sel, setSel] = useState<Set<string> | null>(null)
  const [busy, setBusy] = useState(false)
  const selected = sel ?? new Set(items.filter((c) => !c.exists && !c.problem).map((c) => c.path))
  const toggle = (p: string) => {
    const next = new Set(selected)
    if (next.has(p)) next.delete(p)
    else next.add(p)
    setSel(next)
  }
  const apply = async () => {
    setBusy(true)
    const r = await act('hub.skills.import', [...selected])
    setBusy(false)
    if (!r) return
    for (const f of r.failed.slice(0, 3)) toast.error(t('“{name}” not imported: {reason}', { name: f.name, reason: f.reason }))
    if (r.failed.length > 3) toast.error(t('… and {count} more not imported', { count: r.failed.length - 3 }))
    onDone(r.imported.length)
  }
  return (
    <Modal
      title={t('Import skills from CLIs')}
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {t('Import {count}', { count: selected.size })}
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">{t('Read from the skill folders of Claude Code, Codex, Gemini CLI and OpenCode. {product} copies the folders into its own library – the sources stay unchanged.', { product: PRODUCT_NAME })}</p>
        {scan.loading && !scan.data && <Spinner />}
        {scan.data && items.length === 0 && <span className="text-[13px] text-muted">{t('No skills found in the CLI folders.')}</span>}
        {items.map((c) => {
          const disabled = c.exists || !!c.problem
          return (
            <label key={c.path} className={cx('flex items-start gap-2.5 border-b border-line-soft py-2.5', disabled && 'opacity-70')}>
              <Checkbox className="mt-1" disabled={disabled} checked={selected.has(c.path)} onChange={() => toggle(c.path)} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-medium">{c.name}</span>
                  <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{c.source}</span>
                  {c.exists && <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{t('already there')}</span>}
                  {c.problem && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{c.problem}</span>}
                </div>
                {c.description && <span className="line-clamp-2 text-xs text-muted">{c.description}</span>}
              </div>
            </label>
          )
        })}
      </div>
    </Modal>
  )
}

export function SkillsView() {
  const list = useApi('hub.skills.list', [])
  const [edit, setEdit] = useState<string | null | 'new'>(null)
  const [importing, setImporting] = useState(false)
  const items = list.data ?? []
  const active = items.filter((s) => s.enabled)
  const cost = active.reduce((n, s) => n + s.tokens, 0)

  const setHarness = (s: Skill, h: string, on: boolean) => {
    const off = new Set(s.offHarnesses)
    if (on) off.delete(h)
    else off.add(h)
    void act('hub.skills.setOffHarnesses', s.name, [...off]).then(list.reload)
  }
  const remove = async (s: Skill) => {
    if (!(await confirmDialog(t('Remove skill “{name}”? The folder moves to “skills-entfernt” in the {product} data folder and can be restored from there.', { name: s.name, product: PRODUCT_NAME }), { title: t('Remove skill'), confirmLabel: t('Remove'), danger: true }))) return
    await act('hub.skills.delete', s.name)
    list.reload()
  }

  return (
    <div className="flex flex-col gap-[22px] pt-2">
          <div className="flex items-center gap-3">
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> {t('Import from CLIs')}
            </Button>
            <Button variant="primary" onClick={() => setEdit('new')}>
              <Plus size={14} /> {t('Create skill')}
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">
            {t('Instructions for recurring tasks, for every harness: Claude Code loads them like its own skills; Codex, Gemini, OpenCode and Grok get an overview and read the instructions when they fit. You can turn them off per chat in the composer’s plus menu.')}
            {active.length > 0 && ` ${tn(active.length, 'Always in context: {tokens} for {count} skill.', 'Always in context: {tokens} for {count} skills.', { tokens: tokenText(cost) })}`}
          </p>
          {list.loading && !list.data && <Spinner />}
          {list.data && items.length === 0 && (
            <Empty title={t('No skills yet')} icon={<BookOpen size={18} />}>
              {t('Import skills you already have in Claude Code or Codex, or create a new one.')}
            </Empty>
          )}
          <div className="flex flex-col">
            {items.map((s) => {
              const harnessOff = new Set(s.offHarnesses)
              return (
                <div key={s.name} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                  <div className="pt-0.5">
                    <Switch checked={s.enabled} label={s.enabled ? t('Turn off {name}', { name: s.name }) : t('Turn on {name}', { name: s.name })} onChange={(on) => void act('hub.skills.setEnabled', s.name, on).then(list.reload)} />
                  </div>
                  <div className={cx('flex min-w-0 flex-1 flex-col gap-1', !s.enabled && 'opacity-60')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{s.name}</span>
                      <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{s.source === 'own' ? t('own') : t('from {source}', { source: s.source })}</span>
                      {s.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">{t('SKILL.md missing')}</span>}
                    </div>
                    <span className="line-clamp-2 text-xs text-muted">{s.description}</span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span>
                        {tn(s.files, '{count} file', '{count} files')} · {t('{tokens} context', { tokens: tokenText(s.tokens) })}
                      </span>
                      <MenuButton
                        label={t('Harnesses for {name}', { name: s.name })}
                        placement="bottom-start"
                        width={220}
                        className="inline-flex items-center gap-1 hover:text-ink"
                        items={() =>
                          HARNESS_IDS.map((h) => ({
                            id: h,
                            label: HARNESS_LABELS[h],
                            icon: <HarnessLogo harness={h} size={16} />,
                            checked: !harnessOff.has(h),
                            keepOpen: true,
                            onSelect: () => setHarness(s, h, harnessOff.has(h))
                          }))
                        }
                      >
                        {harnessOff.size === 0 ? t('All harnesses') : t('{on} of {total} harnesses', { on: HARNESS_IDS.length - harnessOff.size, total: HARNESS_IDS.length })} <ChevronDown size={11} />
                      </MenuButton>
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1">
                    <IconButton label={t('Edit')} onClick={() => setEdit(s.name)}>
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton label={t('Remove')} onClick={() => void remove(s)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                </div>
              )
            })}
          </div>
          <SourcesSection kind="skills" onInstalled={list.reload} />
      {importing && (
        <ImportSkillsDialog
          onClose={() => setImporting(false)}
          onDone={(n) => {
            setImporting(false)
            list.reload()
            if (n) toast.success(tn(n, '{count} skill imported', '{count} skills imported'))
          }}
        />
      )}
      {edit && (
        <SkillDialog
          name={edit === 'new' ? null : edit}
          onClose={() => setEdit(null)}
          onSaved={(s) => {
            setEdit(null)
            list.reload()
            toast.success(t('“{name}” saved', { name: s.name }))
          }}
        />
      )}
    </div>
  )
}
