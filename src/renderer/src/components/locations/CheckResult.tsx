import type { LocationCheck, RemoteHarnessStatus } from '@shared/api/locations'
import { HARNESS_LABELS } from '@shared/types'
import { Pill } from '../ui'
import { agoShort, ld } from '../../lib/format'

const ok = { bg: ld('#EEF6EF', 'rgba(124,195,154,0.15)'), fg: ld('#2F6B3A', '#8FD0AB') }
const bad = { bg: ld('#FDF1EF', 'rgba(229,134,122,0.16)'), fg: ld('#A33A31', '#E5867A') }
const neutral = { bg: 'var(--c-hover)', fg: 'var(--c-text2)' }

/** Ergebnis der Ort-Prüfung: erreichbar, CLIs am Ort, Arbeitsordner. */
export function CheckResult({ check }: { check: LocationCheck }) {
  const reach = check.reachable ? ok : bad
  const folder = check.folder === 'exists' ? ok : check.folder === 'missing' ? bad : neutral
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-1.5">
        <Pill {...reach}>{check.reachable ? 'Erreichbar' : 'Nicht erreichbar'}</Pill>
        {check.running === false && <Pill {...bad}>Container gestoppt</Pill>}
        {check.reachable && (
          <Pill {...folder}>{check.folder === 'exists' ? (check.writable ? 'Ordner da' : 'Ordner da, nur lesbar') : check.folder === 'missing' ? 'Ordner fehlt' : 'Ordner unbekannt'}</Pill>
        )}
        {check.mounted === false && <Pill {...bad}>Nicht eingebunden</Pill>}
        {check.logins && check.logins.length > 0 && <Pill {...neutral}>Logins read-only: {check.logins.join(', ')}</Pill>}
        {check.logins && check.logins.length === 0 && check.running && <Pill {...neutral}>Ohne Logins</Pill>}
        <span className="ml-auto text-xs text-faint">geprüft {agoShort(check.checkedAt)}</span>
      </div>
      {check.reachable && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-muted">CLIs:</span>
          {check.clis.length ? (
            check.clis.map((c) => (
              <span key={c.id} title={c.path}>
                <Pill {...neutral}>{c.id}</Pill>
              </span>
            ))
          ) : (
            <span className="text-[#A33A31]">keine gefunden</span>
          )}
          {check.os && <span className="ml-auto text-xs text-faint">{check.os}</span>}
        </div>
      )}
      {check.reachable && check.harnesses && check.harnesses.length > 0 && <RemoteHarnessList list={check.harnesses} />}
      <span className="selectable font-mono text-xs text-muted">{check.folderPath}</span>
      {check.detail && <span className="leading-normal text-[#A33A31]">{check.detail}</span>}
      {check.reachable && check.clis.length > 0 && !check.harnesses && (
        <span className="text-xs leading-normal text-muted">Angemeldet sein müssen die CLIs am Ort selbst – der Leitstand kopiert keine Logins.</span>
      )}
    </div>
  )
}

/** Harnesses am SSH-Ziel: installiert, Version, angemeldet (nur lesend geprüft). */
export function RemoteHarnessList({ list }: { list: RemoteHarnessStatus[] }) {
  return (
    <div className="flex flex-col gap-1" data-testid="remote-harnesses">
      <span className="text-xs text-muted">Harnesses am Ziel</span>
      {list.map((h) => {
        const tone = !h.installed ? neutral : h.loggedIn === false ? bad : h.loggedIn ? ok : neutral
        const state = !h.installed ? 'nicht installiert' : h.loggedIn === false ? 'nicht angemeldet' : h.loggedIn ? 'angemeldet' : 'Anmeldung unbekannt'
        return (
          <div key={h.harness} className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span className="w-[92px] text-ink2">{HARNESS_LABELS[h.harness]}</span>
            <Pill {...tone}>{state}</Pill>
            {h.version && <span className="font-mono text-[11.5px] text-muted">{h.version}</span>}
            {h.detail && h.installed && <span className="basis-full pl-[98px] text-xs leading-snug text-muted">{h.detail}</span>}
          </div>
        )
      })}
      <span className="text-xs leading-normal text-muted">Anmelden musst du dich am Ziel selbst – der Leitstand löst dort keinen Login aus.</span>
    </div>
  )
}
