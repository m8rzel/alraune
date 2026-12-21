// Gemeinsamer Bereich „Quellen“ für Plugins, Skills und Connectors: Quelle hinzufügen (mit Vorschau des Inhalts)
// und Skills bzw. Connectors daraus übernehmen. Format: docs/SOURCES.md.

import { useEffect, useRef, useState } from 'react'
import { Check, FolderGit2, Plus } from 'lucide-react'
import type { MarketplaceView, SourcePreview } from '@shared/api/hub'
import { Button, Field, inputCls, Modal, Spinner } from '../ui'
import { act, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { t, tn } from '@shared/i18n'

const chip = 'rounded-md bg-hover px-1.5 text-[11px] text-text2'

/** „5 Plugins · 19 Skills“ – leere Teile weglassen. */
export const sourceCounts = (m: MarketplaceView) =>
  [m.plugins ? tn(m.plugins, '{count} plugin', '{count} plugins') : '', m.skills ? tn(m.skills, '{count} skill', '{count} skills') : '', m.connectors ? tn(m.connectors, '{count} connector', '{count} connectors') : '']
    .filter(Boolean)
    .join(' · ') || t('empty')

function PreviewList({ title, items }: { title: string; items: { name: string; detail: string }[] }) {
  if (items.length === 0) return null
  return (
    <div className="flex flex-col gap-1">
      <div className="text-xs font-medium text-ink2">
        {title} <span className="text-faint">{items.length}</span>
      </div>
      <div className="flex max-h-[160px] flex-col overflow-y-auto rounded-lg border border-line-soft">
        {items.map((i) => (
          <div key={i.name} className="flex min-w-0 flex-col border-b border-line-soft px-2.5 py-1.5 last:border-b-0">
            <span className="text-[13px]">{i.name}</span>
            {i.detail && <span className="truncate font-mono text-[11px] text-muted">{i.detail}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}

/** Quelle hinzufügen: Adresse eingeben, Inhalt ansehen, dann erst eintragen. */
export function AddSourceDialog({ onClose, onDone }: { onClose: () => void; onDone: (m: MarketplaceView) => void }) {
  const [input, setInput] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<SourcePreview | null>(null)
  // nicht übernommene Vorschau gleich verwerfen (sonst liegt der Clone 15 min im Temp-Ordner)
  const pending = useRef<string | null>(null)
  // zählt jede Vorschau-Anfrage; eine Antwort für eine überholte Anfrage (Dialog zu, Eingabe geändert) wird verworfen
  const generation = useRef(0)
  const discard = () => {
    generation.current++
    if (pending.current) void act('hub.sources.discard', pending.current)
    pending.current = null
  }
  useEffect(() => discard, [])
  const look = async () => {
    discard()
    const mine = generation.current
    setBusy(true)
    const r = await act('hub.sources.preview', input)
    if (mine !== generation.current) {
      if (r) void act('hub.sources.discard', r.token)
      return
    }
    setBusy(false)
    if (r) {
      pending.current = r.token
      setPreview(r)
    }
  }
  const add = async () => {
    if (!preview) return
    setBusy(true)
    const r = await act('hub.sources.add', preview.token)
    pending.current = null
    setBusy(false)
    if (r) onDone(r)
  }
  return (
    <Modal
      title={t('Add source')}
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          {preview ? (
            <Button variant="primary" disabled={busy} onClick={() => void add()}>
              {busy ? <Spinner /> : null} {t('Add “{name}”', { name: preview.name })}
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !input.trim()} onClick={() => void look()}>
              {busy ? <Spinner /> : null} {t('View contents')}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field
          label={t('GitHub repo or Git address')}
          hint={t('A repo with plugins (.claude-plugin/marketplace.json), skills (skills/<name>/SKILL.md) or a connector list (.mcp.json). Private repos use your Git sign-in.')}
        >
          <input
            autoFocus
            className={inputCls}
            value={input}
            onChange={(e) => {
              setInput(e.target.value)
              discard()
              setPreview(null)
            }}
            onKeyDown={(e) => e.key === 'Enter' && input.trim() && !preview && void look()}
            placeholder={t('owner/repo')}
          />
        </Field>
        {preview && (
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-medium">{preview.name}</span>
                <span className={chip}>{preview.source}</span>
              </div>
              {preview.description && <span className="line-clamp-2 text-xs text-muted">{preview.description}</span>}
            </div>
            <PreviewList title="Plugins" items={preview.plugins.map((p) => ({ name: p.name, detail: '' }))} />
            <PreviewList title="Skills" items={preview.skills.map((s) => ({ name: s.name, detail: '' }))} />
            <PreviewList
              title="Connectors"
              items={preview.connectors.map((c) => ({ name: c.name, detail: c.transport === 'stdio' ? `${c.command} ${c.args.join(' ')}` : (c.url ?? '') }))}
            />
            <p className="m-0 text-xs text-muted">{t('Adding installs nothing yet. You take over plugins, skills and connectors one by one afterwards.')}</p>
          </div>
        )}
      </div>
    </Modal>
  )
}

/** Unten auf den Seiten Skills und Connectors: was die Quellen anbieten, mit „Übernehmen“. */
export function SourcesSection({ kind, onInstalled }: { kind: 'skills' | 'connectors'; onInstalled: () => void }) {
  const reloadOn = (e: { type: string }) => e.type === 'marketplaces.updated'
  const skills = useApi('hub.sources.skills', kind === 'skills' ? [] : null, reloadOn)
  const connectors = useApi('hub.sources.connectors', kind === 'connectors' ? [] : null, reloadOn)
  const [adding, setAdding] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const items =
    kind === 'skills'
      ? (skills.data ?? []).map((s) => ({ key: `${s.source}/${s.name}`, source: s.source, name: s.name, detail: s.description, installed: s.installed }))
      : (connectors.data ?? []).map((c) => ({
          key: `${c.source}/${c.name}`,
          source: c.source,
          name: c.name,
          detail: c.description || (c.transport === 'stdio' ? `${c.command} ${c.args.join(' ')}` : (c.url ?? '')),
          installed: c.installed
        }))

  const take = async (source: string, name: string) => {
    setBusy(`${source}/${name}`)
    if (kind === 'skills') {
      const r = await act('hub.sources.installSkill', source, name)
      if (r) toast.success(t('Skill “{name}” added', { name: r.name }))
      skills.reload()
    } else {
      const r = await act('hub.sources.installConnector', source, name)
      if (r)
        toast.success(
          r.missing.length
            ? t('“{name}” created, turned off · still needs: {missing}', { name: r.connector.name, missing: r.missing.join(', ') })
            : t('“{name}” created, turned off · review before turning it on', { name: r.connector.name })
        )
      connectors.reload()
    }
    setBusy(null)
    onInstalled()
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2 border-b border-line pb-2">
        <h2 className="m-0 text-[15px] font-medium">{t('From sources')}</h2>
        <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
          <Plus size={12} /> {t('Add source')}
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="m-0 text-xs text-muted">
          {kind === 'skills'
            ? t('No skills from sources yet. A source is a Git repo with skills/<name>/SKILL.md, even without plugins.')
            : t('No connectors from sources yet. A source is a Git repo with a .mcp.json (Claude Code format), even without plugins.')}
        </p>
      ) : (
        items.map((i) => (
          <div key={i.key} className="flex items-start gap-3 border-b border-line-soft py-2.5">
            <FolderGit2 size={15} className="mt-0.5 flex-none text-faint" />
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-[14px] font-medium">{i.name}</span>
                <span className={chip}>{i.source}</span>
              </div>
              {i.detail && <span className={kind === 'connectors' && !i.detail.includes(' ') ? 'truncate font-mono text-xs text-muted' : 'line-clamp-2 text-xs text-muted'}>{i.detail}</span>}
            </div>
            {i.installed ? (
              <span className="inline-flex flex-none items-center gap-1 pt-1 text-xs text-muted">
                <Check size={12} /> {t('Installed', undefined, 'source')}
              </span>
            ) : (
              <Button size="sm" disabled={busy !== null} onClick={() => void take(i.source, i.name)}>
                {busy === i.key ? <Spinner /> : <Plus size={12} />} {t('Add')}
              </Button>
            )}
          </div>
        ))
      )}
      {adding && (
        <AddSourceDialog
          onClose={() => setAdding(false)}
          onDone={(m) => {
            setAdding(false)
            toast.success(t('Source “{name}” added · {counts}', { name: m.name, counts: sourceCounts(m) }))
          }}
        />
      )}
    </section>
  )
}
