// Teilen-Dialog, oben: was geteilt wird (immer das ganze Projekt) und was auf diesem Rechner bleibt (Dateien).
// Aus einem Thread oder Artefakt heraus zusätzlich „Als Kopie teilen“: Link nur mit diesem Thread, den die andere Person
// lesen oder als eigenes, unabhängiges Projekt übernehmen kann (link-import.ts).
import { useState } from 'react'
import { Copy, FileWarning } from 'lucide-react'
import { PRODUCT_NAME } from '@shared/brand'
import { useApi } from '../../lib/api'
import { toast } from '../../lib/toast'
import { Select } from '../controls'
import { Button, Spinner } from '../ui'
import { useShareAct } from './shareApi'
import { EXPIRY_OPTIONS, SHARED_OMITTED, expiryDays, localFilesText, type ExpiryChoice } from './shareModel'

const expiryOptions = EXPIRY_OPTIONS.map((o) => ({ value: o.value, label: o.value === 'none' ? o.label : `Läuft nach ${o.days === 1 ? 'einem Tag' : `${o.days} Tagen`} ab` }))

/** Geteilt wird das ganze Projekt; Dateien auf dem Rechner gehen nicht mit */
export function ScopeNote({ projectId, fromThread }: { projectId: string; fromThread: boolean }) {
  const files = useApi('share.localFiles', [projectId], (e) => e.type === 'project.updated')
  const notice = localFilesText(files.data)
  return (
    <div className="flex flex-col gap-2">
      <span className="text-[13px] leading-relaxed text-text2">
        Geteilt wird das ganze Projekt mit allen Threads{fromThread ? ' – nicht nur dieser Thread' : ''}.
      </span>
      <span className="text-[12.5px] leading-relaxed text-muted">{SHARED_OMITTED}</span>
      {notice && (
        <span className="flex items-start gap-2 rounded-lg bg-warn-bg px-3 py-2 text-[12.5px] leading-relaxed text-text2">
          <FileWarning size={14} className="mt-0.5 flex-none text-warn" />
          {notice}
        </span>
      )}
    </div>
  )
}

/** Nur diesen Thread als Lese-Link teilen (Momentaufnahme nur dieses Threads) */
export function ThreadCopy({ projectId, threadId, onCreated }: { projectId: string; threadId: string; onCreated: () => void }) {
  const call = useShareAct()
  const [expiry, setExpiry] = useState<ExpiryChoice>('7')
  const [busy, setBusy] = useState(false)
  const files = useApi('share.localFiles', [projectId, threadId], (e) => e.type === 'project.updated')
  const notice = localFilesText(files.data, 'link')
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line2 p-3.5">
      <h3 className="m-0 text-[13px] font-medium text-muted">Als Kopie teilen</h3>
      <span className="text-[12.5px] leading-relaxed text-muted">
        Ein Link nur mit diesem Thread – die anderen Threads des Projekts sind nicht dabei. Er zeigt den Stand von jetzt; wer die Adresse hat, kann ihn ohne Konto im Browser
        lesen oder in {PRODUCT_NAME} als eigenes Projekt übernehmen („Mit mir geteilt“ → „Aus Link übernehmen“). Die Kopie ist danach unabhängig vom Original.
      </span>
      {notice && <span className="text-[12.5px] leading-relaxed text-text2">{notice}</span>}
      <div className="flex flex-col gap-2 @[480px]:flex-row @[480px]:items-center">
        <Select label="Ablauf des Links" value={expiry} onChange={setExpiry} options={expiryOptions} className="@[480px]:max-w-[240px]" />
        <Button
          disabled={busy}
          className="self-start @[480px]:self-auto"
          onClick={async () => {
            setBusy(true)
            const r = await call('share.linkCreate', projectId, expiryDays(expiry), threadId)
            setBusy(false)
            if (!r) return
            if (r.url) void navigator.clipboard.writeText(r.url).then(() => toast.success('Link nur mit diesem Thread angelegt und kopiert'))
            onCreated()
          }}
        >
          {busy ? <Spinner /> : <Copy size={14} />} Link nur mit diesem Thread
        </Button>
      </div>
    </div>
  )
}
