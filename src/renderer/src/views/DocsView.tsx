// Markdown-Docs je Projekt: Editor + Vorschau, Versionen, Kommentare an Textstellen (Anker = Zitat), optional an einen Thread.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Check, FileText, MessageSquareText, Plus, RotateCcw, Send } from 'lucide-react'
import type { HubDoc, HubDocComment } from '@shared/api/hub'
import { HeaderLead } from '../components/HeaderLead'
import { ProjectSelect, selectCls } from '../components/hub/ImportDialog'
import { Markdown } from '../components/Markdown'
import { Button, Empty, inputCls, Spinner, textareaCls } from '../components/ui'
import { act, friendlyError, invoke, useApi } from '../lib/api'
import { agoShort, cx } from '../lib/format'
import { useStore } from '../lib/store'
import { toast } from '../lib/toast'
import { keysOf } from '../lib/shortcuts'
import { keyBelongsElsewhere } from '../lib/keys'
import { confirmDialog, Select } from '../components/controls'
import { ArtifactLockChip, ArtifactRightsButton, useArtifactLock } from '../components/share/ArtifactRights'

type Side = 'comments' | 'versions'
type Mode = 'split' | 'edit' | 'preview'

const norm = (s: string) => s.replace(/\s+/g, ' ').trim()
const anchorFound = (content: string, quote: string) => !quote.trim() || norm(content).includes(norm(quote))

function NewComment({ quote, threads, onCancel, onSave }: { quote: string; threads: { id: string; title: string }[]; onCancel: () => void; onSave: (body: string, threadId: string | null) => void }) {
  const [body, setBody] = useState('')
  const [threadId, setThreadId] = useState('')
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line bg-white p-3 shadow-[0_6px_18px_rgba(0,0,0,0.07)]">
      {quote && <blockquote className="m-0 line-clamp-3 border-l-2 border-[#C96A4A] pl-2 text-xs text-muted">{quote}</blockquote>}
      <textarea aria-label="Kommentar" autoFocus rows={3} className={textareaCls} placeholder="Kommentar" value={body} onChange={(e) => setBody(e.target.value)} />
      <Select
        label="An Thread schicken"
        size="sm"
        className="h-8"
        width={240}
        value={threadId}
        onChange={setThreadId}
        options={[{ value: '', label: 'Nur hier speichern' }, ...threads.map((t) => ({ value: t.id, label: `An Thread: ${t.title}` }))]}
      />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Abbrechen
        </Button>
        <Button size="sm" variant="primary" disabled={!body.trim()} onClick={() => onSave(body, threadId || null)}>
          {threadId ? 'Speichern und senden' : 'Speichern'}
        </Button>
      </div>
    </div>
  )
}

function CommentItem({ c, content, threads, onSelect, onChanged }: { c: HubDocComment; content: string; threads: { id: string; title: string }[]; onSelect: () => void; onChanged: () => void }) {
  const [target, setTarget] = useState('')
  const lost = !anchorFound(content, c.quote)
  const sentTo = c.threadId ? threads.find((t) => t.id === c.threadId)?.title : null
  return (
    <div className={cx('flex flex-col gap-1.5 border-b border-[#F0EEEA] py-2.5 text-[13px]', c.resolved && 'opacity-60')}>
      {c.quote && (
        <button onClick={onSelect} className="text-left" title="Stelle im Editor markieren">
          <blockquote className={cx('m-0 line-clamp-2 border-l-2 pl-2 text-xs text-muted', lost ? 'border-[#D6D3CC] line-through' : 'border-[#C96A4A]')}>{c.quote}</blockquote>
        </button>
      )}
      {lost && <span className="text-[11px] text-[#B5611E]">Stelle steht nicht mehr im Text</span>}
      <span className="whitespace-pre-wrap">{c.body}</span>
      <span className="flex items-center gap-1.5 text-xs text-muted">
        v{c.version} · {agoShort(c.createdAt)}
        {c.sentAt && <> · an „{sentTo ?? 'Thread'}“ geschickt</>}
        <button
          className="ml-auto flex items-center gap-1 rounded px-1 hover:bg-hover hover:text-ink"
          onClick={() => void act('hub.docs.resolveComment', c.id, !c.resolved).then(onChanged)}
        >
          <Check size={12} /> {c.resolved ? 'Wieder öffnen' : 'Erledigt'}
        </button>
      </span>
      {!c.sentAt && threads.length > 0 && (
        <div className="flex gap-1.5">
          <Select
            label="Thread"
            size="sm"
            className="h-7 min-w-0 flex-1 text-xs"
            width={240}
            value={target}
            onChange={setTarget}
            placeholder="An Thread schicken …"
            options={[{ value: '', label: 'An Thread schicken …' }, ...threads.map((t) => ({ value: t.id, label: t.title }))]}
          />
          <Button
            size="sm"
            className="h-7 px-2"
            disabled={!target}
            onClick={() =>
              void act('hub.docs.sendComment', c.id, target).then((r) => {
                if (r) {
                  toast.success('An den Thread geschickt')
                  onChanged()
                }
              })
            }
          >
            <Send size={12} />
          </Button>
        </div>
      )}
    </div>
  )
}

function DocEditor({ doc, onSaved }: { doc: HubDoc; onSaved: (d: HubDoc) => void }) {
  const [title, setTitle] = useState(doc.title)
  const [draft, setDraft] = useState(doc.content)
  // Stand, von dem die Bearbeitung ausging: kommt eine neuere Fassung von anderswo, bleibt der Entwurf und wird beim
  // Speichern mit ihr zusammengeführt (hub.docs.save mit baseVersion)
  const [base, setBase] = useState({ version: doc.version, title: doc.title, content: doc.content })
  const [mode, setMode] = useState<Mode>('split')
  const [side, setSide] = useState<Side>('comments')
  const [pendingQuote, setPendingQuote] = useState<string | null>(null)
  const [viewVersion, setViewVersion] = useState<number | null>(null)
  const editorRef = useRef<HTMLTextAreaElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const comments = useApi('hub.docs.comments', [doc.id])
  const versions = useApi('hub.docs.versions', [doc.id])
  const threadsApi = useApi('threads.list', [doc.projectId], (e) => e.type === 'thread.updated' && e.projectId === doc.projectId)
  const threads = useMemo(() => (threadsApi.data ?? []).map((t) => ({ id: t.id, title: t.title })), [threadsApi.data])
  const dirty = title !== base.title || draft !== base.content
  const behind = dirty && doc.version > base.version
  const shownVersion = viewVersion !== null ? versions.data?.find((v) => v.version === viewVersion) : undefined
  const activity = useApi('sync.collabActivity', [doc.projectId], (e) => e.type === 'project.updated' && e.projectId === doc.projectId)
  const others = [...new Set((activity.data ?? []).filter((a) => a.doc === `doc:${doc.id}`).map((a) => a.by ?? 'einem anderen Gerät'))]

  // Geteiltes Projekt, Rechte je Artefakt: nur lesen/kommentieren → Editor schreibgeschützt (Speichern sperrt auch der Hauptprozess)
  const locked = useArtifactLock(doc.projectId, `doc:${doc.id}`)
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
  useEffect(() => {
    // Ohne eigene Änderung: neuere Fassung (z. B. gemeinsam bearbeitet) direkt übernehmen
    if (dirtyRef.current) return
    setTitle(doc.title)
    setDraft(doc.content)
    setBase({ version: doc.version, title: doc.title, content: doc.content })
  }, [doc.id, doc.version, doc.title, doc.content])

  const save = async () => {
    if (!dirty || locked) return
    const d = await act('hub.docs.save', doc.id, { content: draft, title, baseVersion: base.version })
    if (d) {
      setTitle(d.title)
      setDraft(d.content)
      setBase({ version: d.version, title: d.title, content: d.content })
      onSaved(d)
      versions.reload()
    }
  }
  // Ungespeicherten Stand beim Verlassen sichern: Fenster zu, anderes Doc, andere Ansicht
  const pending = useRef({ id: doc.id, title, draft, dirty, onSaved, baseVersion: base.version, locked: !!locked })
  pending.current = { id: doc.id, title, draft, dirty, onSaved, baseVersion: base.version, locked: !!locked }
  useEffect(() => {
    const flush = () => {
      const p = pending.current
      if (!p.dirty || p.id !== doc.id || p.locked) return
      pending.current = { ...p, dirty: false }
      // Liste danach auffrischen, sonst zeigt das Doc beim Zurückkehren den alten Stand
      invoke('hub.docs.save', p.id, { content: p.draft, title: p.title, baseVersion: p.baseVersion })
        .then((d) => p.onSaved(d))
        .catch((e) => toast.error(`„${p.title}“ nicht gespeichert: ${friendlyError(e)}`))
    }
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [doc.id])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
        e.preventDefault()
        void save()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const quoteFromSelection = (): string => {
    // Markierung in der Vorschau hat Vorrang, sonst die im Editor
    const sel = window.getSelection()
    if (sel && previewRef.current && sel.rangeCount && !sel.isCollapsed && previewRef.current.contains(sel.anchorNode)) return sel.toString()
    const ta = editorRef.current
    if (ta && document.activeElement === ta && ta.selectionEnd > ta.selectionStart) return draft.slice(ta.selectionStart, ta.selectionEnd)
    return ''
  }
  const startComment = () => {
    if (dirty) {
      toast.info('Bitte erst speichern – Kommentare beziehen sich auf eine gespeicherte Version.')
      return
    }
    setSide('comments')
    setPendingQuote(quoteFromSelection().trim())
  }
  const saveComment = async (body: string, threadId: string | null) => {
    const c = await act('hub.docs.comment', { docId: doc.id, quote: pendingQuote ?? '', body, threadId })
    if (!c) return
    setPendingQuote(null)
    comments.reload()
    onSaved({ ...doc, openComments: doc.openComments + 1 })
    if (threadId) toast.success('Kommentar an den Thread geschickt')
  }
  const selectQuote = (quote: string) => {
    const ta = editorRef.current
    if (!ta) return
    const i = draft.indexOf(quote)
    if (i < 0) return
    if (mode === 'preview') setMode('split')
    ta.focus()
    ta.setSelectionRange(i, i + quote.length)
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 gap-4">
      <section className="flex min-w-0 flex-1 flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input aria-label="Titel" className={cx(inputCls, 'h-10 min-w-[200px] flex-1 basis-[240px] border-transparent font-display text-[20px] font-medium tracking-[-0.02em] hover:border-[#E3E1DB]')} value={title} readOnly={!!locked} onChange={(e) => setTitle(e.target.value)} />
          <div role="group" aria-label="Ansicht" className="flex flex-none gap-1">
            {(['edit', 'split', 'preview'] as Mode[]).map((m) => (
              <button
                key={m}
                onClick={() => setMode(m)}
                className={cx('h-[30px] rounded-full border px-3 text-xs font-medium', m === mode ? 'border-ink bg-ink text-white' : 'border-[#E3E1DB] bg-white text-[#33322F] hover:bg-hover')}
              >
                {m === 'edit' ? 'Editor' : m === 'split' ? 'Beides' : 'Vorschau'}
              </button>
            ))}
          </div>
          <Button size="sm" onMouseDown={(e) => e.preventDefault()} onClick={startComment} title="Markierte Stelle kommentieren">
            <MessageSquareText size={13} /> Kommentieren
          </Button>
          {locked ? (
            <ArtifactLockChip role={locked} kind="doc" />
          ) : (
            <Button size="sm" variant="primary" disabled={!dirty} onClick={() => void save()}>
              Speichern
            </Button>
          )}
          {doc.projectId && <ArtifactRightsButton projectId={doc.projectId} artifact={`doc:${doc.id}`} title={doc.title} />}
        </div>
        <div className="text-xs text-muted">
          Version {doc.version} · {agoShort(doc.updatedAt)}
          {dirty && ` · ungespeichert (${keysOf('saveDoc')})`}
          {behind && ' · inzwischen neuere Fassung von anderswo – Speichern führt beide zusammen'}
          {others.length > 0 && <span className="ml-1 rounded-md bg-[#E3F1EA] px-1.5 text-[11px] text-[#2E6B4C]">Gerade auch bearbeitet von {others.join(', ')}</span>}
        </div>
        {shownVersion ? (
          <div className="flex min-h-0 flex-1 flex-col gap-2 rounded-xl border border-line bg-[#FCFBF9] p-4">
            <div className="flex items-center gap-2 text-[13px]">
              <span className="font-medium">Version {shownVersion.version}</span>
              <span className="text-muted">{shownVersion.title}</span>
              <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setViewVersion(null)}>
                Zurück zum aktuellen Stand
              </Button>
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto">
              <Markdown text={shownVersion.content} />
            </div>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 gap-3">
            {mode !== 'preview' && (
              <textarea
                ref={editorRef}
                aria-label="Markdown"
                className={cx(textareaCls, 'min-h-0 flex-1 resize-none font-mono text-[13px]')}
                value={draft}
                readOnly={!!locked}
                onChange={(e) => setDraft(e.target.value)}
                placeholder="# Überschrift&#10;&#10;Text in Markdown …"
              />
            )}
            {mode !== 'edit' && (
              <div ref={previewRef} className="min-h-0 flex-1 overflow-y-auto rounded-[10px] border border-[#F0EEEA] px-4 py-3">
                {draft.trim() ? <Markdown text={draft} /> : <span className="text-[13px] text-faint">Noch leer</span>}
              </div>
            )}
          </div>
        )}
      </section>

      <aside className="flex w-[290px] flex-none flex-col gap-3">
        <div className="flex gap-[18px] border-b border-[#F0EEEA]">
          {(['comments', 'versions'] as Side[]).map((t) => (
            <button key={t} onClick={() => setSide(t)} className={cx('-mb-px pb-2 text-[13px]', side === t ? 'border-b-2 border-ink font-medium' : 'text-muted hover:text-ink')}>
              {t === 'comments' ? `Kommentare${comments.data?.length ? ` (${comments.data.filter((c) => !c.resolved).length})` : ''}` : 'Versionen'}
            </button>
          ))}
        </div>
        {side === 'comments' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {pendingQuote !== null && <NewComment quote={pendingQuote} threads={threads} onCancel={() => setPendingQuote(null)} onSave={(b, t) => void saveComment(b, t)} />}
            {pendingQuote === null && (comments.data ?? []).length === 0 && (
              <div className="py-2 text-[13px] leading-normal text-muted">Text im Editor oder in der Vorschau markieren und auf „Kommentieren“ klicken.</div>
            )}
            {(comments.data ?? []).map((c) => (
              <CommentItem key={c.id} c={c} content={doc.content} threads={threads} onSelect={() => selectQuote(c.quote)} onChanged={comments.reload} />
            ))}
          </div>
        )}
        {side === 'versions' && (
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            {(versions.data ?? []).map((v) => {
              const current = v.version === doc.version
              return (
                <div key={v.id} className={cx('flex flex-col gap-1 rounded-lg px-2.5 py-2', viewVersion === v.version && 'bg-[#F3F1EC]')}>
                  <div className="flex items-center gap-2 text-[13px]">
                    <button className="font-medium hover:underline" onClick={() => setViewVersion(current ? null : v.version)}>
                      Version {v.version}
                    </button>
                    {current && <span className="rounded-md bg-[#E3F1EA] px-1.5 text-[11px] text-[#2E6B4C]">aktuell</span>}
                    <span className="label-mono ml-auto text-xs text-muted">{agoShort(v.createdAt)}</span>
                  </div>
                  {v.author.startsWith('restore:') && <span className="text-xs text-muted">Wiederhergestellt aus {v.author.replace('restore:v', 'Version ')}</span>}
                  {v.author === 'link' && <span className="text-xs text-muted">Aus Link übernommen – fremder Inhalt</span>}
                  {!current && (
                    <div className="flex gap-1.5">
                      <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setViewVersion(v.version)}>
                        Ansehen
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        className="h-6 px-2 text-xs"
                        disabled={!!locked}
                        onClick={async () => {
                          const ok = await confirmDialog(`Der Inhalt von Version ${v.version} wird als neue Version gespeichert. Die aktuelle bleibt im Verlauf erhalten.`, {
                            title: `Version ${v.version} wiederherstellen?`,
                            confirmLabel: 'Wiederherstellen'
                          })
                          if (!ok) return
                          void act('hub.docs.restore', doc.id, v.version).then((d) => {
                            if (d) {
                              setViewVersion(null)
                              onSaved(d)
                              versions.reload()
                            }
                          })
                        }}
                      >
                        <RotateCcw size={12} /> Wiederherstellen
                      </Button>
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </aside>
    </div>
  )
}

export function DocsView() {
  const s = useStore()
  const projects = s.projects.filter((p) => !p.archived)
  const [projectId, setProjectId] = useState<string>(s.projectId ?? projects[0]?.id ?? '')
  // Abgleich und gemeinsames Bearbeiten melden neue Fassungen als project.updated
  const docs = useApi('hub.docs.list', projectId ? [projectId] : null, (e) => e.type === 'project.updated' && e.projectId === projectId)
  const [docId, setDocId] = useState<string | null>(null)
  const [local, setLocal] = useState<HubDoc | null>(null)
  const list = docs.data ?? []
  const listed = list.find((d) => d.id === docId) ?? null
  const doc = local && local.id === docId && (!listed || local.version >= listed.version) ? local : listed

  useEffect(() => {
    if (!projectId && projects[0]) setProjectId(projects[0].id)
  }, [projectId, projects])
  useEffect(() => {
    setDocId(null)
    setLocal(null)
  }, [projectId])
  useEffect(() => {
    if (!docId && list[0]) setDocId(list[0].id)
  }, [docId, list])
  // Aus der Suche (⌘K): Projekt wechseln, dann das Doc wählen, sobald die Liste da ist
  const { focus, clearFocus } = s
  useEffect(() => {
    if (focus?.kind === 'doc' && focus.projectId !== projectId) setProjectId(focus.projectId)
  }, [focus, projectId])
  useEffect(() => {
    if (focus?.kind !== 'doc' || focus.projectId !== projectId || !docs.data || docs.loading) return
    // Liste noch vom vorigen Projekt: warten
    if (docs.data.some((d) => d.projectId !== projectId)) return
    if (list.some((d) => d.id === focus.id)) setDocId(focus.id)
    clearFocus()
  }, [focus, projectId, docs.data, docs.loading, list, clearFocus])

  // ← / → blättert zum vorigen/nächsten Doc der Liste (wie in Folien), solange kein Textfeld den Fokus hat
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') || e.shiftKey || keyBelongsElsewhere(e) || list.length < 2) return
      const i = list.findIndex((d) => d.id === docId)
      const next = list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowRight' ? 1 : -1)))]
      if (!next || next.id === docId) return
      e.preventDefault()
      setDocId(next.id)
      setLocal(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [list, docId])

  const create = async () => {
    const d = await act('hub.docs.create', projectId, 'Neues Doc')
    if (d) {
      docs.reload()
      setDocId(d.id)
      setLocal(d)
    }
  }

  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag flex h-12 flex-none items-center px-4">
        <HeaderLead />
      </div>
      <div className="flex min-h-0 flex-1 gap-5 px-6 pb-6">
        <nav aria-label="Docs" className="flex w-[220px] flex-none flex-col gap-3">
          <h1 className="title-28">Docs</h1>
          {projects.length > 0 && <ProjectSelect projects={projects} value={projectId} onChange={setProjectId} />}
          <Button size="sm" onClick={() => void create()} disabled={!projectId}>
            <Plus size={13} /> Neues Doc
          </Button>
          <div className="flex min-h-0 flex-1 flex-col gap-px overflow-y-auto">
            {docs.loading && !docs.data && <Spinner />}
            {list.map((d) => (
              <button
                key={d.id}
                onClick={() => {
                  setDocId(d.id)
                  setLocal(null)
                }}
                className={cx('flex items-center gap-2 rounded-lg px-2 py-[7px] text-left text-[14px] hover:bg-hover', d.id === docId && 'bg-[#ECEAE5] font-medium')}
              >
                <FileText size={14} className="flex-none text-faint" />
                <span className="min-w-0 flex-1 truncate">{d.title}</span>
                {d.openComments > 0 && <span className="text-xs text-muted">{d.openComments}</span>}
              </button>
            ))}
          </div>
        </nav>
        {projects.length === 0 ? (
          <div className="flex-1 pt-14">
            <Empty title="Noch keine Projekte">Docs gehören zu einem Projekt. Lege zuerst ein Projekt an.</Empty>
          </div>
        ) : doc ? (
          <DocEditor
            key={doc.id}
            doc={doc}
            onSaved={(d) => {
              setLocal(d)
              docs.reload()
            }}
          />
        ) : (
          <div className="flex-1 pt-14">
            <Empty title="Noch keine Docs in diesem Projekt">Specs, Konzepte, Notizen in Markdown – mit Versionen und Kommentaren, die du an Threads schicken kannst.</Empty>
          </div>
        )}
      </div>
    </main>
  )
}
