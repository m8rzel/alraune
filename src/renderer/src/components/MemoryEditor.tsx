import { useEffect, useState } from 'react'
import { t } from '@shared/i18n'
import { History } from 'lucide-react'
import type { MemoryDoc, MemoryVersion } from '@shared/types'
import { act, friendlyError, invoke } from '../lib/api'
import { agoShort, cx } from '../lib/format'
import { toast } from '../lib/toast'
import { Markdown } from './Markdown'
import { Button, Modal } from './ui'
import { confirmDialog } from './controls'

/** Markdown-Editor mit Vorschau und Versionsliste für ein Memory-Dokument. */
export function MemoryEditor({ doc, onClose, onSaved }: { doc: MemoryDoc; onClose: () => void; onSaved?: (d: MemoryDoc) => void }) {
  const [text, setText] = useState(doc.content)
  const [mode, setMode] = useState<'split' | 'edit' | 'preview'>('split')
  const [versions, setVersions] = useState<MemoryVersion[] | null>(null)
  const [versionsErr, setVersionsErr] = useState<string | null>(null)
  const [showVersions, setShowVersions] = useState(false)
  const [viewing, setViewing] = useState<MemoryVersion | null>(null)
  const [busy, setBusy] = useState(false)
  const dirty = text !== doc.content

  useEffect(() => {
    if (!showVersions || versions) return
    invoke('memory.versions', doc.id)
      .then((v) => setVersions([...v].sort((a, b) => b.version - a.version)))
      .catch((e) => setVersionsErr(friendlyError(e)))
  }, [showVersions, versions, doc.id])

  const save = async () => {
    setBusy(true)
    const res = await act('memory.save', doc.id, text)
    setBusy(false)
    if (res) {
      toast.success(t('{title} saved · version {version}', { title: doc.title, version: res.version }))
      onSaved?.(res)
      onClose()
    }
  }

  return (
    <Modal
      title={
        <span className="flex items-center gap-2">
          {doc.title}
          <span className="font-mono text-xs font-normal text-muted">
            {doc.slug}.md · v{doc.version}
          </span>
        </span>
      }
      onClose={() => {
        if (!dirty) return onClose()
        void confirmDialog(t('Discard unsaved changes?'), { title: t('Discard changes'), confirmLabel: t('Discard'), danger: true }).then((ok) => ok && onClose())
      }}
      width={Math.min(1080, window.innerWidth - 80)}
      footer={
        <>
          <Button variant="ghost" className="mr-auto" onClick={() => setShowVersions((v) => !v)}>
            <History size={14} /> {t('Versions')}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" disabled={!dirty || busy} onClick={save}>
            {t('Save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2 pt-1">
        <div className="flex gap-1 self-start rounded-[9px] bg-line p-0.5 text-xs">
          {(['edit', 'split', 'preview'] as const).map((m) => (
            <button key={m} onClick={() => setMode(m)} className={cx('h-6 rounded-[7px] px-2.5', mode === m ? 'bg-white font-medium shadow-[0_1px_2px_rgba(0,0,0,0.08)]' : 'text-muted')}>
              {m === 'edit' ? t('Edit') : m === 'split' ? t('Both') : t('Preview')}
            </button>
          ))}
        </div>
        <div className="flex h-[56vh] gap-3">
          {mode !== 'preview' && (
            <textarea
              value={viewing ? viewing.content : text}
              readOnly={!!viewing}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 's' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault()
                  if (dirty) void save()
                }
              }}
              className="h-full min-w-0 flex-1 resize-none rounded-xl border border-[#E3E1DB] bg-[#FCFBF9] p-3.5 font-mono text-[13px] leading-[1.6] outline-none focus:border-[#C9C7C1]"
              spellCheck={false}
            />
          )}
          {mode !== 'edit' && (
            <div className="h-full min-w-0 flex-1 overflow-y-auto rounded-xl border border-line p-4">
              <Markdown text={(viewing ? viewing.content : text) || t('*Empty*')} className="md-sm" />
            </div>
          )}
          {showVersions && (
            <div className="flex h-full w-[220px] flex-none flex-col gap-1 overflow-y-auto border-l border-line pl-3">
              <span className="pb-1 text-xs font-medium text-muted">{t('Versions')}</span>
              {versionsErr && <span className="text-xs text-muted">{versionsErr}</span>}
              {!versions && !versionsErr && <span className="text-xs text-muted">{t('Loading …')}</span>}
              <button className={cx('flex flex-col rounded-lg px-2 py-1.5 text-left text-xs hover:bg-hover', !viewing && 'bg-[#F3F1EC]')} onClick={() => setViewing(null)}>
                <span className="font-medium">{t('Current state')}</span>
                <span className="text-muted">{dirty ? t('unsaved') : `v${doc.version}`}</span>
              </button>
              {versions?.map((v) => (
                <button key={v.id} className={cx('flex flex-col rounded-lg px-2 py-1.5 text-left text-xs hover:bg-hover', viewing?.id === v.id && 'bg-[#F3F1EC]')} onClick={() => setViewing(v)}>
                  <span className="font-medium">{t('Version {version}', { version: v.version })}</span>
                  <span className="text-muted">
                    {v.author} · {agoShort(v.createdAt)}
                  </span>
                </button>
              ))}
              {viewing && (
                <Button
                  size="sm"
                  className="mt-2"
                  onClick={() => {
                    setText(viewing.content)
                    setViewing(null)
                  }}
                >
                  {t('Use this version')}
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
