import { AppWindow } from 'lucide-react'
import type { AppControlActivityMeta } from '@shared/api/browser'
import { act } from '../../lib/api'

/** Status der App-Steuerung (Bedienungshilfen). Der Knopf öffnet nur die Systemeinstellungen, ändert nichts. */
export function AppControlCard({ meta }: { meta: AppControlActivityMeta }) {
  const missing = Array.isArray(meta.missing) ? meta.missing : []
  return (
    <div className="flex flex-col gap-2 rounded-[14px] border border-[#E9E7E1] bg-white px-3 py-2.5">
      <div className="flex items-center gap-2 text-[13px] font-medium">
        <AppWindow size={14} className="flex-none text-muted" />
        App-Steuerung {meta.trusted ? 'hat die Berechtigung' : 'braucht die Bedienungshilfen-Berechtigung'}
      </div>
      {missing.length > 0 && (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-xs leading-normal text-[#4A4945]">
          {missing.map((m, i) => (
            <li key={i}>{m}</li>
          ))}
        </ul>
      )}
      {!meta.trusted && meta.platform === 'darwin' && (
        <button
          type="button"
          onClick={() => void act('appControl.openSettings')}
          className="h-[30px] self-start rounded-lg border border-[#E3E1DB] bg-white px-2.5 text-xs font-medium text-[#4A4945] transition-colors hover:bg-[#F7F6F3]"
        >
          Systemeinstellungen öffnen
        </button>
      )}
    </div>
  )
}
