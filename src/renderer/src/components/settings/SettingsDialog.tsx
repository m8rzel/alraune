// Settings as a dialog like claude.ai and the project settings: sections on the left, content on the right with header and
// close. Appearance (System/Light/Dark), coordinator, permissions, account, storage & key, billing, organization,
// usage (quotas), harnesses, routing, connectors, skills, plugins, devices, keyboard shortcuts, data (data folder,
// archived projects). Harnesses through devices used to be separate pages in the sidebar. Open with ⌘, or "Settings…"
// in the app menu or by jumping to a section (store.openSettings); section list in lib/settingsSections.ts.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArchiveRestore, BookOpen, Building2, CreditCard, FolderOpen, Gauge, Keyboard, KeyRound, Database, Laptop, Monitor, Moon, Plug, Puzzle, Server, Signpost, Settings2, ShieldCheck, Sun, User, X } from 'lucide-react'
import type { ThemeSource } from '@shared/api/ui'
import { ShortcutList } from '../ShortcutList'
import { HarnessModelEffortFields, type HarnessModelEffortValue } from '../HarnessModelEffortFields'
import { GlobalPermissionsPanel, GlobalSimulatorPermissions, GlobalWebPermissions } from '../phase2/GlobalPermissions'
import { QuotaPanel } from '../phase2/QuotaPanel'
import { SyncSettings } from '../sync/SyncSettings'
import { BillingSettings } from '../share/BillingSettings'
import { OrgSettings } from '../share/OrgSettings'
import { ConnectorsView } from '../../views/ConnectorsView'
import { HarnessView, RoutingView } from '../../views/HarnessView'
import { PluginsView } from '../../views/PluginsView'
import { SkillsView } from '../../views/SkillsView'
import { BrowserEngineSetting } from './BrowserEngineSetting'
import { FontSizeSetting } from './FontSizeSetting'
import { ProjectsDirSetting } from './ProjectsDirSetting'
import { DevicesSettings } from './DevicesSettings'
import { LiveSecretsSettings } from './LiveSecretsSettings'
import { DictationSetting } from './DictationSetting'
import { LiveWritesSetting } from './LiveWritesSetting'
import { Button, IconButton, Modal, ProjectIcon } from '../ui'
import { act, invoke, useApi } from '../../lib/api'
import { cx } from '../../lib/format'
import { SETTINGS_SECTIONS, settingsLabel, type SettingsSection } from '../../lib/settingsSections'
import { useStore } from '../../lib/store'
import { useTheme } from '../../lib/theme'
import { toast } from '../../lib/toast'
import { Select } from '../controls'
import { LOCALES, getLocale, t, type Locale } from '@shared/i18n'
import { changeLocale } from '../../lib/locale'
import { UpdateSettings } from '../UpdateNotice'

const ICONS: Record<SettingsSection, ReactNode> = {
  general: <Settings2 size={16} />,
  permissions: <ShieldCheck size={16} />,
  account: <User size={16} />,
  sync: <KeyRound size={16} />,
  billing: <CreditCard size={16} />,
  org: <Building2 size={16} />,
  usage: <Gauge size={16} />,
  harness: <Server size={16} />,
  routing: <Signpost size={16} />,
  connectors: <Plug size={16} />,
  skills: <BookOpen size={16} />,
  plugins: <Puzzle size={16} />,
  secrets: <KeyRound size={16} />,
  devices: <Laptop size={16} />,
  shortcuts: <Keyboard size={16} />,
  data: <Database size={16} />
}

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
    // Fixed preview colors via inline style: the dark redirection of the hex classes must not apply here.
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

/** Global default of the coordinator: applies to all projects without their own choice. */
function CoordinatorDefault() {
  const def = useApi('coordinator.default', [], (e) => e.type === 'projects.changed')
  const [draft, setDraft] = useState<HarnessModelEffortValue | null>(null)
  const value: HarnessModelEffortValue = draft ?? { harness: def.data?.harness ?? 'claude-code', model: def.data?.model ?? '', effort: def.data?.effort ?? '' }
  const dirty = !!draft
  return (
    <Row label={t('Coordinator')} hint={t('Default for all projects without their own choice. Any installed and signed-in harness works.')}>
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
                    toast.success(t('Coordinator default saved'))
                  }
                })
              }
            >
              {t('Save')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setDraft(null)}>
              {t('Discard')}
            </Button>
          </div>
        )}
      </div>
    </Row>
  )
}

function General() {
  const [theme, setTheme] = useTheme()
  const dictation = useApi('dictation.available', [])
  return (
    <>
      <Row label={t('Software update')} hint={t('New versions are checked for after launch and every 30 minutes and downloaded in the background.')}>
        <UpdateSettings />
      </Row>
      <Row label={t('Language')} hint={t('Choose the language of the app. Agents answer in this language too.')}>
        <Select<Locale> label={t('Language')} value={getLocale()} onChange={changeLocale} options={LOCALES.map((l) => ({ value: l.id, label: l.label }))} width={220} />
      </Row>
      <Row label={t('Projects folder')} hint={t('Projects from other devices and clones from GitHub go here, and choosing a folder starts here. Applies to this device only.')}>
        <ProjectsDirSetting />
      </Row>
      <CoordinatorDefault />
      {dictation.data?.available && (
        <Row label={t('Dictation')} hint={t('How your voice becomes text when you press the microphone in the input field.')}>
          <DictationSetting />
        </Row>
      )}
      <Row label={t('Appearance', undefined, 'theme')} hint={t('System follows the macOS setting.')}>
        <div className="grid max-w-[460px] grid-cols-3 gap-3">
          <ThemeCard id="system" label={t('System')} icon={<Monitor size={14} />} current={theme} onPick={setTheme} />
          <ThemeCard id="light" label={t('Light', undefined, 'theme')} icon={<Sun size={14} />} current={theme} onPick={setTheme} />
          <ThemeCard id="dark" label={t('Dark')} icon={<Moon size={14} />} current={theme} onPick={setTheme} />
        </div>
      </Row>
      <Row label={t('Font size')} hint={t('Applies to this device only.')}>
        <FontSizeSetting />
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
      <Row label={t('Name')} hint={t('From the macOS user account.')}>
        <span className="text-[14px]">{account.data?.fullName ?? account.data?.userName ?? '…'}</span>
      </Row>
      <Row label={t('Device')}>
        <span className="text-[14px]">{s.info?.deviceName ?? '…'}</span>
        <Button size="sm" variant="ghost" className="ml-3" onClick={() => s.openSettings('devices')}>
          {t('View devices')}
        </Button>
      </Row>
      <Row label={t('Plans')} hint={t('You manage the sign-in for each harness under Harnesses.')}>
        <div className="flex flex-col gap-1 text-[14px]">
          {(harness.data ?? []).map((h) => (
            <span key={h.id} className="flex gap-2">
              <span className="w-[120px] text-muted">{h.label}</span>
              {h.status === 'connected' ? (h.plan ?? t('signed in')) : h.status === 'not_installed' ? t('not installed') : h.status === 'not_logged_in' ? t('not signed in') : t('Error')}
            </span>
          ))}
          <Button size="sm" className="mt-2 self-start" onClick={() => s.openSettings('harness')}>
            {t('Open Harnesses')}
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
      <Row label={t('Data folder')} hint={t('Database, artifacts, worktrees.')}>
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate font-mono text-[12.5px] text-text2" title={s.info?.dataDir}>
            {s.info?.dataDir ?? '…'}
          </span>
          <Button size="sm" onClick={() => s.info && void invoke('ui.openFolder', s.info.dataDir).then((ok) => !ok && toast.error(t('Data folder not found')))}>
            <FolderOpen size={13} /> {t('In Finder')}
          </Button>
        </div>
      </Row>
      <Row label={t('Archived projects')} hint={t('Archived projects are hidden, but not deleted.')}>
        <div className="flex flex-col gap-1">
          {archived.data?.length === 0 && <span className="text-[13px] text-muted">{t('None.')}</span>}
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
                    toast.success(t('“{name}” restored', { name: p.name }))
                  }
                }}
              >
                <ArchiveRestore size={13} /> {t('Restore')}
              </Button>
            </div>
          ))}
        </div>
      </Row>
    </>
  )
}

/** Settings dialog; up to 1100 px × 80 % of the window height. Below 860 px window width the navigation becomes a bar above the content. */
export function SettingsDialog() {
  const s = useStore()
  const sec = s.settings
  const nav = useRef<HTMLElement>(null)
  // As a bar (narrow window or zoom): bring the chosen section into view, also after a jump from outside
  useEffect(() => {
    nav.current?.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [sec])
  if (!sec) return null
  return (
    <Modal title={t('Settings')} onClose={s.closeSettings} width={1100} height="80vh" bare>
      <div className="flex min-h-0 flex-1 max-[860px]:flex-col">
        <nav
          ref={nav}
          aria-label={t('Settings sections')}
          className="flex w-[212px] flex-none flex-col gap-px overflow-y-auto border-r border-line-soft bg-raised px-2.5 py-3.5 max-[860px]:w-auto max-[860px]:flex-row max-[860px]:items-center max-[860px]:overflow-x-auto max-[860px]:overflow-y-hidden max-[860px]:border-r-0 max-[860px]:border-b max-[860px]:py-2"
        >
          {SETTINGS_SECTIONS.map((x, i) => [
            // Group header like on claude.ai: only in the vertical navigation, in the narrow bar the order is enough
            (i === 0 || SETTINGS_SECTIONS[i - 1].group !== x.group) && (
              <div key={'g:' + x.group} className={cx('truncate px-2.5 pb-1 text-[12px] text-faint max-[860px]:hidden', i > 0 && 'pt-3')}>
                {x.group}
              </div>
            ),
            <button
              key={x.id}
              aria-current={sec === x.id ? 'page' : undefined}
              onClick={() => s.openSettings(x.id)}
              className={cx(
                'flex flex-none items-center gap-2.5 whitespace-nowrap rounded-lg px-2.5 py-[7px] text-left text-[14px]',
                sec === x.id ? 'bg-active font-medium text-ink' : 'text-text2 hover:bg-hover hover:text-ink'
              )}
            >
              <span className="text-muted">{ICONS[x.id]}</span>
              {x.label}
            </button>
          ])}
        </nav>
        <section className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex flex-none items-center px-6 pt-4 pb-1">
            <h2 className="m-0 text-[17px] font-medium">{settingsLabel(sec)}</h2>
            <IconButton label={t('Close')} className="ml-auto -mr-2 h-7 w-7" onClick={s.closeSettings}>
              <X size={15} />
            </IconButton>
          </header>
          {/* Wide sections (billing, organization, storage) scroll within the content; the navigation stays put */}
          <div key={sec} className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">
            {sec === 'general' && <General />}
            {sec === 'permissions' && (
              <>
                <Row label={t('Level')} hint={t('How freely the agents may work – for all projects and chats without a project.')}>
                  <GlobalPermissionsPanel />
                </Row>
                <Row label={t('Websites in the browser')} hint={t('What agents may do in the “Browser for tests” below. Projects can choose differently.')}>
                  <GlobalWebPermissions />
                </Row>
                <Row label={t('Simulators')} hint={t('What agents may do with the simulators on this computer. Projects can choose differently.')}>
                  <GlobalSimulatorPermissions />
                </Row>
                <BrowserEngineSetting />
              </>
            )}
            {sec === 'account' && <Account />}
            {sec === 'sync' && <SyncSettings />}
            {sec === 'billing' && <BillingSettings />}
            {sec === 'org' && <OrgSettings />}
            {sec === 'usage' && <QuotaPanel />}
            {sec === 'shortcuts' && <ShortcutList />}
            {sec === 'data' && <Data />}
            {sec === 'harness' && <HarnessView />}
            {sec === 'routing' && <RoutingView />}
            {sec === 'connectors' && <ConnectorsView />}
            {sec === 'skills' && <SkillsView />}
            {sec === 'plugins' && <PluginsView />}
            {sec === 'devices' && <DevicesSettings />}
            {sec === 'secrets' && (
              <>
                <LiveWritesSetting />
                <LiveSecretsSettings />
              </>
            )}
          </div>
        </section>
      </div>
    </Modal>
  )
}
