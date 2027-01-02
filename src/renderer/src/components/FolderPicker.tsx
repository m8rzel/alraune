// Choose a folder on another computer of the user: the system dialog only knows the folders of this one.
// The other computer decides which folders it shows (src/main/projects/folders.ts); only their names come over.
import { useCallback, useEffect, useRef, useState } from 'react'
import { CornerLeftUp, Folder, FolderCheck, FolderPlus } from 'lucide-react'
import type { FolderListing } from '@shared/api/project-tools'
import { t, tn } from '@shared/i18n'
import { friendlyError, invoke } from '../lib/api'
import { cx } from '../lib/format'
import { Button, inputCls, Modal, Spinner } from './ui'

const rowCls = 'flex h-9 w-full flex-none items-center gap-2.5 border-b border-line-soft px-3 text-left text-[13.5px] hover:bg-hover focus-visible:bg-hover'

export function FolderPicker({
  device,
  start,
  forProject,
  onPick,
  onClose
}: {
  device: { id: string; name: string }
  /** Folder to open first; empty = where most projects lie */
  start: string
  /** The folder itself becomes the project: not the home folder and not one that already is a project */
  forProject: boolean
  onPick: (path: string) => void
  onClose: () => void
}) {
  const [listing, setListing] = useState<FolderListing | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<{ text: string; path: string | null } | null>(null)
  const [newName, setNewName] = useState<string | null>(null)
  const [creating, setCreating] = useState(false)
  const request = useRef(0)
  const list = useRef<HTMLDivElement>(null)

  const load = useCallback(
    async (path: string | null): Promise<boolean> => {
      const mine = ++request.current
      setLoading(true)
      setError(null)
      try {
        const next = await invoke('projects.folders', path, device.id)
        if (mine !== request.current) return true
        setListing(next)
        setNewName(null)
        list.current?.scrollTo({ top: 0 })
        return true
      } catch (err) {
        if (mine === request.current) setError({ text: friendlyError(err), path })
        return false
      } finally {
        if (mine === request.current) setLoading(false)
      }
    },
    [device.id]
  )
  useEffect(() => {
    // A path typed by hand may not exist there
    void load(start || null).then((ok) => (ok || !start ? ok : load(null)))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load])

  const create = async () => {
    const name = newName?.trim()
    if (!listing || !name || creating) return
    setCreating(true)
    try {
      await load(await invoke('projects.makeFolder', listing.path, name, device.id))
    } catch (err) {
      setError({ text: friendlyError(err), path: listing.path })
    }
    setCreating(false)
  }

  const taken = forProject && listing?.project
  const usable = !!listing && !loading && !error && (!forProject || (listing.selectable && !listing.project))
  return (
    <Modal
      title={t('Choose a folder on {device}', { device: device.name })}
      onClose={onClose}
      width={520}
      footer={
        <>
          <span className="mr-auto min-w-0 text-xs text-muted">{taken ? t('This folder is already the project “{name}”.', { name: taken }) : forProject && listing && !listing.selectable ? t('Open a folder or create a new one.') : null}</span>
          <Button variant="ghost" onClick={onClose}>
            {t('Cancel')}
          </Button>
          <Button variant="primary" className="max-w-[240px]" disabled={!usable} onClick={() => listing && onPick(listing.path)}>
            <span className="truncate">{listing ? t('Use “{name}”', { name: listing.name }) : t('Choose')}</span>
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2.5 pt-1" data-testid="folder-picker">
        {listing && listing.places.length > 1 && (
          <div className="flex flex-wrap gap-1.5">
            {listing.places.map((p) => (
              <button key={p.path} type="button" title={p.path} onClick={() => void load(p.path)} className={cx('max-w-[180px] truncate rounded-lg border px-2.5 py-1 text-[12.5px]', p.path === listing.path ? 'border-ink text-ink' : 'border-line2 text-text2 hover:bg-hover')}>
                {p.name}
              </button>
            ))}
          </div>
        )}
        <div className="truncate font-mono text-[12.5px] text-muted" title={listing?.path}>
          {listing?.path ?? '…'}
        </div>
        {error && (
          <div role="alert" className="flex items-center gap-3 rounded-[10px] border border-line bg-raised px-3 py-2 text-[13px] text-danger">
            <span className="min-w-0 flex-1">{error.text}</span>
            <Button type="button" size="sm" className="flex-none" onClick={() => void load(error.path)}>
              {t('Try again')}
            </Button>
          </div>
        )}
        <div ref={list} aria-busy={loading} className={cx('flex h-[300px] flex-col overflow-y-auto rounded-xl border border-line2', loading && listing && 'opacity-60')}>
          {!listing && loading && (
            <div className="flex items-center gap-2 px-3 py-3 text-[13px] text-muted">
              <Spinner /> {t('Loading folders …')}
            </div>
          )}
          {listing?.parent && (
            <button type="button" className={rowCls} onClick={() => void load(listing.parent)}>
              <CornerLeftUp size={15} className="flex-none text-muted" /> {t('Up to the parent folder')}
            </button>
          )}
          {listing &&
            (newName === null ? (
              <button type="button" className={rowCls} onClick={() => setNewName('')}>
                <FolderPlus size={15} className="flex-none text-muted" /> {t('New folder here')}
              </button>
            ) : (
              <form
                className="flex flex-none items-center gap-2 border-b border-line-soft px-3 py-1.5"
                onSubmit={(e) => {
                  e.preventDefault()
                  void create()
                }}
              >
                <FolderPlus size={15} className="flex-none text-muted" />
                <input autoFocus className={cx(inputCls, 'h-[30px] text-[13px]')} maxLength={100} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('Folder name')} aria-label={t('Folder name')} />
                <Button size="sm" type="submit" className="flex-none" disabled={!newName.trim() || creating}>
                  {t('Create')}
                </Button>
              </form>
            ))}
          {listing?.folders.map((f) => (
            <button key={f.path} type="button" className={rowCls} onClick={() => void load(f.path)}>
              {f.project ? <FolderCheck size={15} className="flex-none text-muted" /> : <Folder size={15} className="flex-none text-muted" />}
              <span className="min-w-0 flex-1 truncate">{f.name}</span>
              {f.project && <span className="flex-none text-xs text-muted">{t('already a project')}</span>}
            </button>
          ))}
          {listing && !listing.folders.length && <div className="px-3 py-2.5 text-[13px] text-muted">{t('No folders in here.')}</div>}
          {!!listing?.more && <div className="px-3 py-2.5 text-[13px] text-muted">{tn(listing.more, '{count} more folder is not shown.', '{count} more folders are not shown.')}</div>}
        </div>
      </div>
    </Modal>
  )
}
