// Skills: Anleitungen (Ordner mit SKILL.md), die jede Harness bekommt – Claude Code lädt sie nativ, die übrigen lesen
// sie bei Bedarf über eine Übersicht im Systemkontext. Übernehmen aus den Skill-Ordnern der CLIs, selbst anlegen.
import { useEffect, useState } from 'react'
import { BookOpen, ChevronDown, Download, Pencil, Plus, X } from 'lucide-react'
import { SKILL_NAME_RE as NAME_RE, type SkillView as Skill } from '@shared/api/hub'
import { HARNESS_IDS, HARNESS_LABELS } from '@shared/types'
import { HeaderLead } from '../components/HeaderLead'
import { HarnessLogo } from '../components/HarnessLogo'
import { MenuButton } from '../components/Menu'
import { Button, Empty, Field, IconButton, inputCls, Modal, Spinner, Switch, textareaCls } from '../components/ui'
import { Checkbox, confirmDialog } from '../components/controls'
import { act, invoke, useApi } from '../lib/api'
import { cx, tokenText } from '../lib/format'
import { toast } from '../lib/toast'
import { SourcesSection } from '../components/hub/SourcesSection'
import { PRODUCT_NAME } from '@shared/brand'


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
      title={name ? `Skill „${name}“ bearbeiten` : 'Neuer Skill'}
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || !loaded || !nameOk || !draft.description.trim()} onClick={() => void save()}>
            {busy ? <Spinner /> : null} Speichern
          </Button>
        </>
      }
    >
      {!loaded ? (
        <Spinner />
      ) : (
        <div className="flex flex-col gap-3">
          <Field label="Name" hint={draft.name && !nameOk ? <span className="text-danger">Nur Kleinbuchstaben, Ziffern und Bindestriche</span> : 'z. B. release-notes'}>
            <input className={inputCls} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value.trim() })} placeholder="release-notes" />
          </Field>
          <Field label="Wann benutzen?" hint="Die Harness sieht ständig nur Name und diese Beschreibung und entscheidet danach, ob sie den Skill öffnet.">
            <textarea className={textareaCls} rows={3} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} placeholder="Schreibt Release-Notes aus den Commits seit dem letzten Tag. Benutzen, wenn …" />
          </Field>
          <Field label="Anleitung (Markdown)">
            <textarea className={cx(textareaCls, 'font-mono text-[13px]')} rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} placeholder={'# Release-Notes\n\n1. …'} />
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
    for (const f of r.failed.slice(0, 3)) toast.error(`„${f.name}“ nicht übernommen: ${f.reason}`)
    if (r.failed.length > 3) toast.error(`… und ${r.failed.length - 3} weitere nicht übernommen`)
    onDone(r.imported.length)
  }
  return (
    <Modal
      title="Skills aus CLIs übernehmen"
      onClose={onClose}
      width={680}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          <Button variant="primary" disabled={busy || selected.size === 0} onClick={() => void apply()}>
            {busy ? <Spinner /> : null} {selected.size} übernehmen
          </Button>
        </>
      }
    >
      <div className="flex max-h-[60vh] flex-col gap-1 overflow-y-auto">
        <p className="m-0 mb-1 text-xs text-muted">Gelesen aus den Skill-Ordnern von Claude Code, Codex, Gemini CLI und OpenCode. {PRODUCT_NAME} kopiert die Ordner in die eigene Bibliothek – die Quellen bleiben unverändert.</p>
        {scan.loading && !scan.data && <Spinner />}
        {scan.data && items.length === 0 && <span className="text-[13px] text-muted">Keine Skills in den Ordnern der CLIs gefunden.</span>}
        {items.map((c) => {
          const disabled = c.exists || !!c.problem
          return (
            <label key={c.path} className={cx('flex items-start gap-2.5 border-b border-line-soft py-2.5', disabled && 'opacity-70')}>
              <Checkbox className="mt-1" disabled={disabled} checked={selected.has(c.path)} onChange={() => toggle(c.path)} />
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-[14px] font-medium">{c.name}</span>
                  <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{c.source}</span>
                  {c.exists && <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">schon da</span>}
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
    if (!(await confirmDialog(`Skill „${s.name}“ entfernen? Der Ordner wandert in „skills-entfernt“ im ${PRODUCT_NAME}-Datenordner und lässt sich von dort zurückholen.`, { title: 'Skill entfernen', confirmLabel: 'Entfernen', danger: true }))) return
    await act('hub.skills.delete', s.name)
    list.reload()
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[880px] flex-col gap-[22px] px-8 pt-2 pb-10">
          <div className="flex items-center gap-3">
            <h1 className="title-28">Skills</h1>
            <Button className="ml-auto" onClick={() => setImporting(true)}>
              <Download size={14} /> Aus CLIs übernehmen
            </Button>
            <Button variant="primary" onClick={() => setEdit('new')}>
              <Plus size={14} /> Skill anlegen
            </Button>
          </div>
          <p className="m-0 -mt-2 text-[13px] leading-normal text-muted">
            Anleitungen für wiederkehrende Aufgaben, für jede Harness: Claude Code lädt sie wie eigene Skills, Codex, Gemini, OpenCode und Grok bekommen eine Übersicht und lesen die Anleitung, wenn
            sie passt. Im Plus-Menü des Eingabefelds lassen sie sich je Chat abwählen.
            {active.length > 0 && ` Ständig im Kontext: ${tokenText(cost)} für ${active.length} ${active.length === 1 ? 'Skill' : 'Skills'}.`}
          </p>
          {list.loading && !list.data && <Spinner />}
          {list.data && items.length === 0 && (
            <Empty title="Noch keine Skills" icon={<BookOpen size={18} />}>
              Übernimm Skills, die du schon in Claude Code oder Codex hast, oder lege einen neuen an.
            </Empty>
          )}
          <div className="flex flex-col">
            {items.map((s) => {
              const harnessOff = new Set(s.offHarnesses)
              return (
                <div key={s.name} className="flex items-start gap-3 border-b border-line-soft py-3.5">
                  <div className="pt-0.5">
                    <Switch checked={s.enabled} label={`${s.name} ${s.enabled ? 'ausschalten' : 'einschalten'}`} onChange={(on) => void act('hub.skills.setEnabled', s.name, on).then(list.reload)} />
                  </div>
                  <div className={cx('flex min-w-0 flex-1 flex-col gap-1', !s.enabled && 'opacity-60')}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[14px] font-medium">{s.name}</span>
                      <span className="rounded-md bg-hover px-1.5 text-[11px] text-text2">{s.source === 'own' ? 'eigener' : `aus ${s.source}`}</span>
                      {s.missing && <span className="rounded-md bg-danger-bg px-1.5 text-[11px] text-danger">SKILL.md fehlt</span>}
                    </div>
                    <span className="line-clamp-2 text-xs text-muted">{s.description}</span>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted">
                      <span>
                        {s.files} {s.files === 1 ? 'Datei' : 'Dateien'} · {tokenText(s.tokens)} Kontext
                      </span>
                      <MenuButton
                        label={`Harnesses für ${s.name}`}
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
                        {harnessOff.size === 0 ? 'Alle Harnesses' : `${HARNESS_IDS.length - harnessOff.size} von ${HARNESS_IDS.length} Harnesses`} <ChevronDown size={11} />
                      </MenuButton>
                    </div>
                  </div>
                  <div className="flex flex-none items-center gap-1">
                    <IconButton label="Bearbeiten" onClick={() => setEdit(s.name)}>
                      <Pencil size={14} />
                    </IconButton>
                    <IconButton label="Entfernen" onClick={() => void remove(s)}>
                      <X size={15} />
                    </IconButton>
                  </div>
                </div>
              )
            })}
          </div>
          <SourcesSection kind="skills" onInstalled={list.reload} />
        </div>
      </div>
      {importing && (
        <ImportSkillsDialog
          onClose={() => setImporting(false)}
          onDone={(n) => {
            setImporting(false)
            list.reload()
            if (n) toast.success(`${n} ${n === 1 ? 'Skill' : 'Skills'} übernommen`)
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
            toast.success(`„${s.name}“ gespeichert`)
          }}
        />
      )}
    </main>
  )
}
