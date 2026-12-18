// Gemeinsamer Bereich „Quellen“ für Plugins, Skills und Connectors: Quelle hinzufügen (mit Vorschau des Inhalts)
// und Skills bzw. Connectors daraus übernehmen. Format: docs/QUELLEN.md.

import { useEffect, useRef, useState } from 'react'
import { Check, FolderGit2, Plus } from 'lucide-react'
import type { MarketplaceView, SourcePreview } from '@shared/api/hub'
import { Button, Field, inputCls, Modal, Spinner } from '../ui'
import { act, useApi } from '../../lib/api'
import { toast } from '../../lib/toast'

const chip = 'rounded-md bg-hover px-1.5 text-[11px] text-text2'

/** „5 Plugins · 19 Skills“ – leere Teile weglassen. */
export const sourceCounts = (m: MarketplaceView) =>
  [m.plugins ? `${m.plugins} Plugins` : '', m.skills ? `${m.skills} Skills` : '', m.connectors ? `${m.connectors} Connectors` : ''].filter(Boolean).join(' · ') || 'leer'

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
      title="Quelle hinzufügen"
      onClose={onClose}
      width={560}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Abbrechen
          </Button>
          {preview ? (
            <Button variant="primary" disabled={busy} onClick={() => void add()}>
              {busy ? <Spinner /> : null} „{preview.name}“ hinzufügen
            </Button>
          ) : (
            <Button variant="primary" disabled={busy || !input.trim()} onClick={() => void look()}>
              {busy ? <Spinner /> : null} Inhalt ansehen
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field
          label="GitHub-Repo oder Git-Adresse"
          hint="Ein Repo mit Plugins (.claude-plugin/marketplace.json), Skills (skills/<name>/SKILL.md) oder einer Connector-Liste (.mcp.json). Private Repos gehen über deine Git-Anmeldung."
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
            placeholder="besitzer/repo"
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
            <p className="m-0 text-xs text-muted">Hinzufügen installiert noch nichts – Plugins, Skills und Connectors übernimmst du danach einzeln.</p>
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
      if (r) toast.success(`Skill „${r.name}“ übernommen`)
      skills.reload()
    } else {
      const r = await act('hub.sources.installConnector', source, name)
      if (r)
        toast.success(
          r.missing.length
            ? `„${r.connector.name}“ angelegt, ausgeschaltet · bitte noch eintragen: ${r.missing.join(', ')}`
            : `„${r.connector.name}“ angelegt, ausgeschaltet · vor dem Einschalten ansehen`
        )
      connectors.reload()
    }
    setBusy(null)
    onInstalled()
  }

  return (
    <section className="flex flex-col gap-2">
      <div className="flex items-center gap-2 border-b border-line pb-2">
        <h2 className="m-0 text-[15px] font-medium">Aus Quellen</h2>
        <Button size="sm" className="ml-auto" onClick={() => setAdding(true)}>
          <Plus size={12} /> Quelle hinzufügen
        </Button>
      </div>
      {items.length === 0 ? (
        <p className="m-0 text-xs text-muted">
          {kind === 'skills'
            ? 'Noch keine Skills aus Quellen. Eine Quelle ist ein Git-Repo mit skills/<name>/SKILL.md – auch ohne Plugins.'
            : 'Noch keine Connectors aus Quellen. Eine Quelle ist ein Git-Repo mit einer .mcp.json (Format von Claude Code) – auch ohne Plugins.'}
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
                <Check size={12} /> Vorhanden
              </span>
            ) : (
              <Button size="sm" disabled={busy !== null} onClick={() => void take(i.source, i.name)}>
                {busy === i.key ? <Spinner /> : <Plus size={12} />} Übernehmen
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
            toast.success(`Quelle „${m.name}“ hinzugefügt · ${sourceCounts(m)}`)
          }}
        />
      )}
    </section>
  )
}
