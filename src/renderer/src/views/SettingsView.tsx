// Einstellungen wie claude.ai: links Bereiche, rechts Inhalt. Darstellung (System/Hell/Dunkel), Rechte, Konto,
// Nutzung (Kontingente), Tastaturkürzel, Daten (Datenordner, archivierte Projekte).
import { useState, type ReactNode } from 'react'
import { ArchiveRestore, Building2, CreditCard, FolderOpen, Gauge, Keyboard, KeyRound, Database, Monitor, Moon, Settings2, ShieldCheck, Sun, User } from 'lucide-react'
import type { ThemeSource } from '@shared/api/ui'
import { ShortcutList } from '../components/ShortcutList'
import { HarnessModelEffortFields, type HarnessModelEffortValue } from '../components/HarnessModelEffortFields'
import { GlobalPermissionsPanel } from '../components/phase2/GlobalPermissions'
import { QuotaPanel } from '../components/phase2/QuotaPanel'
import { SyncSettings } from '../components/sync/SyncSettings'
import { BillingSettings } from '../components/share/BillingSettings'
import { OrgSettings } from '../components/share/OrgSettings'
import { Button, ProjectIcon } from '../components/ui'
import { act, invoke, useApi } from '../lib/api'
import { cx } from '../lib/format'
import { useStore, type SettingsSection } from '../lib/store'
import { useTheme } from '../lib/theme'
import { toast } from '../lib/toast'

const SECTIONS: { id: SettingsSection; label: string; icon: ReactNode }[] = [
  { id: 'general', label: 'Allgemein', icon: <Settings2 size={16} /> },
  { id: 'permissions', label: 'Rechte', icon: <ShieldCheck size={16} /> },
  { id: 'account', label: 'Konto', icon: <User size={16} /> },
  { id: 'sync', label: 'Speicherort & Schlüssel', icon: <KeyRound size={16} /> },
  { id: 'billing', label: 'Abo', icon: <CreditCard size={16} /> },
  { id: 'org', label: 'Organisation', icon: <Building2 size={16} /> },
  { id: 'usage', label: 'Nutzung', icon: <Gauge size={16} /> },
  { id: 'shortcuts', label: 'Tastaturkürzel', icon: <Keyboard size={16} /> },
  { id: 'data', label: 'Daten', icon: <Database size={16} /> }
]

function Row({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex items-start gap-6 border-b border-line-soft py-4 last:border-0">
      <div className="flex w-[180px] flex-none flex-col gap-0.5">
        <span className="text-[14px] font-medium">{label}</span>
        {hint && <span className="text-[13px] leading-normal text-muted">{hint}</span>}
      </div>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

function ThemeCard({ id, label, icon, current, onPick }: { id: ThemeSource; label: string; icon: ReactNode; current: ThemeSource; onPick: (t: ThemeSource) => void }) {
  const preview = (dark: boolean) => (
    // Feste Vorschaufarben per Inline-Style: die Dunkel-Umleitung der Hex-Klassen darf hier nicht greifen.
    <span className="flex h-full flex-1 flex-col gap-1 p-2" style={{ background: dark ? '#0E0E10' : '#FFFFFF' }}>
      <span className="h-1.5 w-8 rounded-full" style={{ background: dark ? '#2A2A2E' : '#E2E2E5' }} />
      <span className="h-1.5 w-12 rounded-full" style={{ background: dark ? '#2A2A2E' : '#E2E2E5' }} />
      <span className="mt-auto ml-auto h-3 w-8 rounded-md" style={{ background: '#3E63FF' }} />
    </span>
  )
  return (
    <button aria-pressed={current === id} onClick={() => onPick(id)} className="flex min-w-0 flex-col gap-2 text-left">
      <span className={cx('flex h-[84px] overflow-hidden rounded-xl border-2', current === id ? 'border-accent' : 'border-line2 hover:border-line3')}>
        {id === 'system' ? (
          <>
            {preview(false)}
            {preview(true)}
          </>
        ) : (
          preview(id === 'dark')
        )}
      </span>
      <span className="flex items-center gap-1.5 text-[13px]">
        {icon} {label}
      </span>
    </button>
  )
}

/** Globaler Standard des Koordinators: gilt für alle Projekte ohne eigene Wahl. */
function CoordinatorDefault() {
  const def = useApi('coordinator.default', [], (e) => e.type === 'projects.changed')
  const [draft, setDraft] = useState<HarnessModelEffortValue | null>(null)
  const value: HarnessModelEffortValue = draft ?? { harness: def.data?.harness ?? 'claude-code', model: def.data?.model ?? '', effort: def.data?.effort ?? '' }
  const dirty = !!draft
  return (
    <Row label="Koordinator" hint="Standard für alle Projekte ohne eigene Wahl. Jede installierte und angemeldete Harness ist möglich.">
      <div className="flex max-w-[520px] flex-col gap-2.5">
        <HarnessModelEffortFields value={value} onChange={(v) => setDraft({ ...v, harness: v.harness || 'claude-code' })} />
        {dirty && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="primary"
              onClick={() =>
                void act('coordinator.setDefault', { harness: value.harness || 'claude-code', model: value.model.trim() || null, effort: value.effort || null }).then((r) => {
                  if (r) {
                    setDraft(null)
                    def.reload()
                    toast.success('Koordinator-Standard gespeichert')
                  }
                })
              }
            >
              Speichern
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              Verwerfen
            </Button>
          </div>
        )}
      </div>
    </Row>
  )
}

function General() {
  const [theme, setTheme] = useTheme()
  return (
    <>
      <CoordinatorDefault />
      <Row label="Darstellung" hint="System folgt der macOS-Einstellung.">
        <div className="grid max-w-[460px] grid-cols-3 gap-3">
          <ThemeCard id="system" label="System" icon={<Monitor size={14} />} current={theme} onPick={setTheme} />
          <ThemeCard id="light" label="Hell" icon={<Sun size={14} />} current={theme} onPick={setTheme} />
          <ThemeCard id="dark" label="Dunkel" icon={<Moon size={14} />} current={theme} onPick={setTheme} />
        </div>
      </Row>
    </>
  )
}

function Account() {
  const s = useStore()
  const account = useApi('ui.account', [])
  const harness = useApi('harness.list', [], (e) => e.type === 'harness.updated')
  return (
    <>
      <Row label="Name" hint="Aus dem macOS-Benutzerkonto.">
        <span className="text-[14px]">{account.data?.fullName ?? account.data?.userName ?? '…'}</span>
      </Row>
      <Row label="Gerät">
        <span className="text-[14px]">{s.info?.deviceName ?? '…'}</span>
        <Button size="sm" variant="ghost" className="ml-3" onClick={() => s.setDialog({ kind: 'devices' })}>
          Geräte ansehen
        </Button>
      </Row>
      <Row label="Abos" hint="Anmeldung je Harness verwaltest du unter Harnesses & Abos.">
        <div className="flex flex-col gap-1 text-[14px]">
          {(harness.data ?? []).map((h) => (
            <span key={h.id} className="flex gap-2">
              <span className="w-[120px] text-muted">{h.label}</span>
              {h.status === 'connected' ? (h.plan ?? 'angemeldet') : h.status === 'not_installed' ? 'nicht installiert' : h.status === 'not_logged_in' ? 'nicht angemeldet' : 'Fehler'}
            </span>
          ))}
          <Button size="sm" className="mt-2 self-start" onClick={() => s.go('harness')}>
            Harnesses & Abos öffnen
          </Button>
        </div>
      </Row>
    </>
  )
}

function Data() {
  const s = useStore()
  const archived = useApi('projects.listArchived', [], (e) => e.type === 'projects.changed')
  return (
    <>
      <Row label="Datenordner" hint="Datenbank, Artefakte, Worktrees.">
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text2" title={s.info?.dataDir}>
            {s.info?.dataDir ?? '…'}
          </span>
          <Button size="sm" onClick={() => s.info && void invoke('ui.openFolder', s.info.dataDir).then((ok) => !ok && toast.error('Datenordner nicht gefunden'))}>
            <FolderOpen size={13} /> Im Finder
          </Button>
        </div>
      </Row>
      <Row label="Archivierte Projekte" hint="Archivierte Projekte sind ausgeblendet, aber nicht gelöscht.">
        <div className="flex flex-col gap-1">
          {archived.data?.length === 0 && <span className="text-[13px] text-muted">Keine.</span>}
          {archived.data?.map((p) => (
            <div key={p.id} className="flex items-center gap-2.5 rounded-lg px-1 py-1">
              <ProjectIcon id={p.id} name={p.name} color={p.color} size={20} />
              <span className="min-w-0 flex-1 truncate text-[14px]">{p.name}</span>
              <Button
                size="sm"
                variant="ghost"
                onClick={async () => {
                  if (await act('projects.update', p.id, { archived: false })) {
                    archived.reload()
                    s.reloadProjects()
                    toast.success(`„${p.name}“ wiederhergestellt`)
                  }
                }}
              >
                <ArchiveRestore size={13} /> Wiederherstellen
              </Button>
            </div>
          ))}
        </div>
      </Row>
    </>
  )
}

export function SettingsView() {
  const s = useStore()
  const sec = s.settingsSection
  return (
    <main className="flex min-w-0 flex-1 flex-col">
      <div className="drag h-12 flex-none" />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex w-full max-w-[920px] flex-col gap-6 px-8 pb-12">
          <h1 className="title-28">Einstellungen</h1>
          <div className="flex gap-8">
            <nav aria-label="Einstellungsbereiche" className="flex w-[180px] flex-none flex-col gap-px">
              {SECTIONS.map((x) => (
                <button
                  key={x.id}
                  onClick={() => s.openSettings(x.id)}
                  className={cx('flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-left text-[14px]', sec === x.id ? 'bg-active font-medium text-ink' : 'text-text2 hover:bg-hover hover:text-ink')}
                >
                  <span className="text-muted">{x.icon}</span>
                  {x.label}
                </button>
              ))}
            </nav>
            <section className="min-w-0 flex-1">
              {sec === 'general' && <General />}
              {sec === 'permissions' && (
                <Row label="Rechte" hint="Wie frei die Agenten arbeiten dürfen – für alle Projekte und Chats ohne Projekt.">
                  <GlobalPermissionsPanel />
                </Row>
              )}
              {sec === 'account' && <Account />}
              {sec === 'sync' && <SyncSettings />}
              {sec === 'billing' && <BillingSettings />}
              {sec === 'org' && <OrgSettings />}
              {sec === 'usage' && <QuotaPanel />}
              {sec === 'shortcuts' && <ShortcutList />}
              {sec === 'data' && <Data />}
            </section>
          </div>
        </div>
      </div>
    </main>
  )
}
