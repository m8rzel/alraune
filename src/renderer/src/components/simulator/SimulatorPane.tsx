// Tab "Simulator" next to the chat: header with menus, device choice and zoom, the device, floating bar below.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowLeft, Camera, Check, ChevronDown, Copy, Expand, House, MousePointer2, Play, Power, RotateCcw, RotateCw, Smartphone, Square, SquareDashedMousePointer, Unplug, Video, Wrench, ZoomIn, ZoomOut } from 'lucide-react'
import { androidReady, iosReady, simPlatform, type SimCapture, type SimDevice, type SimElementInfo, type SimPlatform, type SimSetup } from '@shared/api/simulator'
import { t } from '@shared/i18n'
import { act, friendlyError, invoke, useApi } from '../../lib/api'
import { addToThreadChat } from '../../lib/chatContext'
import { cx } from '../../lib/format'
import { IS_MAC } from '../../lib/platform'
import { usePref } from '../../lib/prefs'
import { keyLabel } from '../../lib/shortcuts'
import { toast } from '../../lib/toast'
import { useProjectData } from '../../views/project/ProjectData'
import { MenuButton, type MenuEntry } from '../Menu'
import { Button, IconButton, Spinner } from '../ui'
import { fitScale, isLandscape, turned, zoomStep } from './geometry'
import { SimulatorScreen } from './SimulatorScreen'

const STAGE_PADDING = { x: 48, top: 54, bottom: 84 }

export function SimulatorPane({ threadId }: { threadId: string }) {
  const { threads } = useProjectData()
  const mine = (e: { type: string; threadId?: string | null }) => e.type === 'sim.updated' && e.threadId === threadId
  const session = useApi('sim.session', [threadId], mine)
  const devices = useApi('sim.devices', [], (e) => e.type === 'sim.updated' && !!e.devices)
  const setup = useApi('sim.setup', [])
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [zoom, setZoom] = usePref<number | 'fit'>('simulatorZoom', 'fit')
  const [showFrame, setShowFrame] = usePref<boolean>('simulatorFrame', true)
  const [picking, setPicking] = useState(false)
  const [highlight, setHighlight] = useState<SimElementInfo['frame'] | null>(null)
  const s = session.data ?? null
  const android = !!s && simPlatform(s.device.udid) === 'android'
  /** Setup page the user has asked for although another platform is ready */
  const [settingUp, setSettingUp] = useState<SimPlatform | null>(null)
  const thread = threads.find((x) => x.id === threadId)

  const stage = useRef<HTMLDivElement>(null)
  const [area, setArea] = useState({ width: 0, height: 0 })
  useEffect(() => {
    const el = stage.current
    if (!el) return
    const ro = new ResizeObserver(() => setArea({ width: el.clientWidth - STAGE_PADDING.x, height: el.clientHeight - STAGE_PADDING.top - STAGE_PADDING.bottom }))
    ro.observe(el)
    return () => ro.disconnect()
  }, [!!s]) // eslint-disable-line react-hooks/exhaustive-deps

  const attaching = useRef(false)
  const attach = useCallback(
    async (d: SimDevice) => {
      if (attaching.current) return
      attaching.current = true
      setSettingUp(null)
      setBusy(d.name)
      setError(null)
      try {
        await invoke('sim.attach', threadId, d.udid)
      } catch (e) {
        setError(friendlyError(e))
      }
      attaching.current = false
      setBusy(null)
      session.reload()
      devices.reload()
    },
    [threadId] // eslint-disable-line react-hooks/exhaustive-deps
  )

  const size = s ? (showFrame && s.frame ? s.frame : s.screen) : { width: 1, height: 1 }
  const scale = s ? (zoom === 'fit' ? fitScale(area, size, isLandscape(s.orientation)) : zoom) : 1
  const button = (name: string) => void act('sim.input', threadId, { type: 'button', name })
  const rotate = (clockwise: boolean) => s && void act('sim.rotate', threadId, turned(s.orientation, clockwise))
  const saved = (c: SimCapture | undefined | null, text: string) => c && toast.withAction(text, t('Show in Finder'), () => void act('sim.reveal', c.path))
  const photo = async () => saved(await act('sim.photo', threadId, true), t('Picture saved and copied'))
  const record = async () => {
    const wasOn = !!s?.recording
    const c = await act('sim.record', threadId, !wasOn)
    if (!wasOn || c === undefined) return
    if (c) saved(c, t('Video saved'))
    else toast.info(t('Nothing recorded: nothing moved on the screen.'))
  }
  const askAgent = async () => {
    const name = s ? `${s.device.name} (${s.device.runtime})` : null
    const both = !!setup.data && iosReady(setup.data) && androidReady(setup.data)
    const forAndroid = android || (!s && !!setup.data && !iosReady(setup.data))
    const text = name
      ? forAndroid
        ? t('Build the app of this project for Android and start it on the open emulator {device}. Then show briefly what you see.', { device: name })
        : t('Build the app of this project for the iPhone simulator and start it on the open device {device}. Then show briefly what you see.', { device: name })
      : both
        ? t('Build the app of this project for the simulator (iPhone or Android, whichever the project is meant for; if both, iPhone), open one and start the app there. Then show briefly what you see.')
        : forAndroid
          ? t('Build the app of this project for Android, open an emulator and start the app there. Then show briefly what you see.')
          : t('Build the app of this project for the iPhone simulator, open a simulator and start the app there. Then show briefly what you see.')
    if ((await act('threads.send', threadId, text)) !== undefined) toast.success(t('Sent to the agent'))
  }
  const pick = async (p: { x: number; y: number }) => {
    setPicking(false)
    const [el, shot] = await Promise.all([act('sim.elementAt', threadId, p.x, p.y), act('sim.photo', threadId, false)])
    if (!s || !shot) return
    setHighlight(el?.frame ?? { x: p.x - 12, y: p.y - 12, width: 24, height: 24 })
    setTimeout(() => setHighlight(null), 1600)
    const r = (n: number) => Math.round(n)
    const unit = android ? 'dp' : 'pt'
    const lines = [
      `Simulator: ${s.device.name}, ${s.device.runtime}, ${s.screen.width}×${s.screen.height} ${unit}`,
      `Point: ${r(p.x)}, ${r(p.y)}`,
      ...(el ? [`Element: ${el.role}`, el.label && `Label: ${el.label}`, el.value && `Value: ${el.value}`, el.identifier && `Identifier: ${el.identifier}`, `Frame: x ${r(el.frame.x)}, y ${r(el.frame.y)}, ${r(el.frame.width)}×${r(el.frame.height)} ${unit}`] : ['No accessible element at this point'])
    ].filter(Boolean)
    addToThreadChat(threadId, { label: t('Element: {name}', { name: el?.label || el?.identifier || el?.role || `${r(p.x)}, ${r(p.y)}` }), content: lines.join('\n'), image: { path: shot.path, name: shot.name } })
    toast.success(t('Added to the message'))
  }
  // Esc ends the selection instead of closing the tab
  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      setPicking(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [picking])

  const off = !s
  const editItems = (): MenuEntry[] => [
    { label: IS_MAC ? t('Paste text from the Mac') : t('Paste text from this computer'), icon: <Copy size={14} />, shortcut: keyLabel('⌘V'), disabled: off, onSelect: () => void act('sim.paste', threadId, null) },
    { label: t('Select all', undefined, 'simulator'), shortcut: keyLabel('⌘A'), disabled: off, onSelect: () => void act('sim.input', threadId, { type: 'key', code: 'KeyA', modifiers: ['command'] }) },
    { kind: 'separator' },
    { label: t('Copy picture'), icon: <Camera size={14} />, disabled: off, onSelect: () => void photo() },
    { label: t('Select element for the chat'), icon: <SquareDashedMousePointer size={14} />, disabled: off, onSelect: () => setPicking(true) }
  ]
  const deviceItems = (): MenuEntry[] => [
    ...(android ? [{ label: t('Back', undefined, 'simulator'), icon: <ArrowLeft size={14} />, onSelect: () => button('back') } as MenuEntry] : []),
    { label: 'Home', icon: <House size={14} />, disabled: off, onSelect: () => button('home') },
    { label: android ? t('Recent apps') : t('App switcher'), disabled: off, onSelect: () => button('app-switcher') },
    { label: t('Lock'), disabled: off, onSelect: () => button('lock') },
    { kind: 'separator' },
    { label: t('Rotate left'), icon: <RotateCcw size={14} />, disabled: off, onSelect: () => rotate(false) },
    { label: t('Rotate right'), icon: <RotateCw size={14} />, disabled: off, onSelect: () => rotate(true) },
    {
      label: t('Appearance'),
      disabled: off,
      submenu: [
        { label: t('Light'), onSelect: () => void act('sim.appearance', threadId, 'light') },
        { label: t('Dark'), onSelect: () => void act('sim.appearance', threadId, 'dark') }
      ]
    },
    ...(android
      ? []
      : ([
          { kind: 'separator' },
          { label: t('Repair input'), description: t('Restarts the home screen, open apps close'), icon: <Wrench size={14} />, disabled: off, onSelect: () => void act('sim.repairInput', threadId) }
        ] as MenuEntry[]))
  ]
  const viewItems = (): MenuEntry[] => [
    { label: t('Fit'), checked: zoom === 'fit', onSelect: () => setZoom('fit') },
    { label: '100 %', checked: zoom === 1, onSelect: () => setZoom(1) },
    { label: t('Zoom in'), onSelect: () => setZoom(zoomStep(scale, 1)) },
    { label: t('Zoom out'), onSelect: () => setZoom(zoomStep(scale, -1)) },
    { kind: 'separator' },
    { label: t('Show device frame'), checked: showFrame, onSelect: () => setShowFrame(!showFrame) }
  ]
  const deviceChoice = (): MenuEntry[] => {
    const entry = (d: SimDevice): MenuEntry => ({
      id: d.udid,
      label: d.name,
      description: `${d.runtime}${d.threadId && d.threadId !== threadId ? ` · ${t('used by “{title}”', { title: d.threadTitle ?? '' })}` : d.state === 'booted' ? ` · ${d.startedHere || d.udid === s?.device.udid ? t('started', undefined, 'simulator') : t('running, started elsewhere')}` : ` · ${t('off', undefined, 'simulator')}`}`,
      checked: d.udid === s?.device.udid,
      disabled: !!busy || (!!d.threadId && d.threadId !== threadId),
      onSelect: () => d.udid !== s?.device.udid && void attach(d)
    })
    const list = devices.data ?? []
    const label = (text: string): MenuEntry => ({ kind: 'label', label: text })
    const groups = (['ios', 'android'] as const).map((p) => ({ p, list: list.filter((d) => simPlatform(d.udid) === p) })).filter((g) => g.list.length).sort((x, y) => x.list.length - y.list.length)
    // One platform: by state. Both: by platform, the shorter list first, because nobody would see it below the other one
    const entries = groups.length > 1 ? groups.flatMap((g) => [label(g.p === 'ios' ? t('iPhone and iPad') : 'Android'), ...g.list.map(entry)]) : byState(list)
    function byState(all: SimDevice[]): MenuEntry[] {
      const on = all.filter((d) => d.state === 'booted')
      const rest = all.filter((d) => d.state !== 'booted')
      return [...(on.length ? [label(t('Running', undefined, 'simulator')), ...on.map(entry)] : []), ...(rest.length ? [label(t('Off', undefined, 'simulator')), ...rest.map(entry)] : [])]
    }
    return [
      ...(s
        ? ([
            { label: t('Disconnect'), description: t('The device keeps running for now'), icon: <Unplug size={14} />, onSelect: () => void act('sim.detach', threadId) },
            { label: t('Shut down {device}', { device: s.device.name }), description: s.device.startedHere ? undefined : t('Started elsewhere, shut it down there'), icon: <Power size={14} />, disabled: !s.device.startedHere, onSelect: () => void act('sim.shutdown', threadId, s.device.udid) },
            { kind: 'separator' }
          ] as MenuEntry[])
        : []),
      ...entries,
      ...(offers.length ? [...(entries.length ? [{ kind: 'separator' } as MenuEntry] : []), ...offers.map((p): MenuEntry => ({ label: p === 'ios' ? t('Set up iPhone …') : t('Set up Android …'), icon: <Wrench size={14} />, onSelect: () => setSettingUp(p) }))] : [])
    ]
  }

  const missing = !!setup.data && !iosReady(setup.data) && !androidReady(setup.data)
  const showSetup = !!setup.data && (missing || !!settingUp)
  /** Platforms that could still be set up */
  const offers = setup.data ? [setup.data.ios.supported && !iosReady(setup.data) && ('ios' as const), !androidReady(setup.data) && ('android' as const)].filter((p) => !!p) : []
  const recheck = () => {
    setup.reload()
    devices.reload()
  }
  const menuBtn = 'flex h-7 items-center gap-1 rounded-md px-2 text-[13px] text-text2 hover:bg-hover hover:text-ink aria-expanded:bg-hover'
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="simulator-pane">
      <div className="flex h-10 flex-none items-center gap-1 border-b border-line-soft px-3">
        <span className="mr-2 truncate text-[13px] font-medium">{!s ? t('Simulator') : android ? t('Android Emulator') : t('iOS Simulator')}</span>
        {(
          [
            [t('Edit', undefined, 'simulator'), editItems],
            [t('Device', undefined, 'simulator'), deviceItems],
            [t('View', undefined, 'simulator'), viewItems]
          ] as const
        ).map(([label, items]) => (
          <MenuButton key={label} label={label} items={items} width={250} className={menuBtn}>
            {label} <ChevronDown size={12} className="text-faint" />
          </MenuButton>
        ))}
        <button type="button" onClick={() => void askAgent()} disabled={!thread || missing} className="ml-auto flex h-7 min-w-0 items-center gap-1.5 rounded-lg bg-raised2 px-2.5 text-[13px] font-medium text-ink hover:bg-active disabled:opacity-50">
          <Play size={12} className="flex-none" /> <span className="truncate">{t('Have the agent run it')}</span>
        </button>
      </div>
      <div className="flex h-11 flex-none items-center gap-1 border-b border-line-soft px-3">
        <MenuButton label={t('Choose device')} items={deviceChoice} width={290} onOpenChange={(o) => o && devices.reload()} className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-0.5 text-left hover:bg-hover">
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="truncate text-[13px] text-ink">{s?.device.name ?? t('No device')}</span>
            <span className="truncate text-[11px] text-muted">{s?.device.runtime ?? t('Choose a simulator')}</span>
          </span>
          <ChevronDown size={13} className="flex-none text-muted" />
        </MenuButton>
        <span className="ml-auto flex flex-none items-center gap-0.5">
          <IconButton label={t('Zoom out')} className="h-7 w-7" disabled={off} onClick={() => setZoom(zoomStep(scale, -1))}>
            <ZoomOut size={15} />
          </IconButton>
          <IconButton label={t('Fit')} aria-pressed={zoom === 'fit'} className={cx('h-7 w-7', zoom === 'fit' && 'bg-active text-ink')} disabled={off} onClick={() => setZoom('fit')}>
            <Expand size={14} />
          </IconButton>
          <button type="button" title={t('Actual size')} aria-label={t('Actual size')} aria-pressed={zoom === 1} disabled={off} onClick={() => setZoom(1)} className={cx('h-7 rounded-lg px-1.5 text-[11.5px] tabular-nums text-text2 hover:bg-hover hover:text-ink disabled:opacity-40', zoom === 1 && 'bg-active text-ink')}>
            {Math.round(scale * 100)} %
          </button>
          <IconButton label={t('Zoom in')} className="h-7 w-7" disabled={off} onClick={() => setZoom(zoomStep(scale, 1))}>
            <ZoomIn size={15} />
          </IconButton>
        </span>
      </div>
      {s && !showSetup ? (
        <div className="relative min-h-0 flex-1 bg-raised">
          <div ref={stage} className="absolute inset-0 overflow-auto">
            <div className="flex min-h-full w-max min-w-full items-center justify-center" style={{ padding: `${STAGE_PADDING.top}px ${STAGE_PADDING.x / 2}px ${STAGE_PADDING.bottom}px` }}>
              {area.width > 0 && <SimulatorScreen session={s} scale={scale} showFrame={showFrame} picking={picking} highlight={highlight} onPick={(p) => void pick(p)} />}
            </div>
          </div>
          <div className="pointer-events-none absolute inset-x-0 top-3 flex flex-col items-center gap-2">
            {(s.agentStep || picking) && (
              <Pill testId="simulator-agent">
                <MousePointer2 size={13} className="flex-none text-accent" />
                {picking ? t('Click an element, Esc cancels') : t('The agent is using the device: {step}', { step: s.agentStep ?? '' })}
              </Pill>
            )}
            {busy && (
              <Pill testId="simulator-switching">
                <Spinner /> {t('Starting {device} …', { device: busy })}
              </Pill>
            )}
            {error && !busy && (
              <Pill testId="simulator-error">
                <span className="text-danger">{error}</span>
                <button type="button" className="pointer-events-auto font-medium text-link" onClick={() => setError(null)}>
                  {t('Close')}
                </button>
              </Pill>
            )}
            {s.inputBlocked && (
              <Pill>
                {t('Xcode is holding the input of this device.')}
                <button type="button" className="pointer-events-auto font-medium text-link" onClick={() => void act('sim.repairInput', threadId)}>
                  {t('Repair input')}
                </button>
              </Pill>
            )}
          </div>
          <div role="toolbar" aria-label={t('Device controls')} className="absolute bottom-5 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-2xl border border-line bg-pop p-1.5 shadow-(--c-shadow-pop)">
            {android && (
              <IconButton label={t('Back', undefined, 'simulator')} onClick={() => button('back')}>
                <ArrowLeft size={16} />
              </IconButton>
            )}
            <IconButton label="Home" onClick={() => button('home')}>
              <House size={16} />
            </IconButton>
            {android && (
              <IconButton label={t('Recent apps')} onClick={() => button('app-switcher')}>
                <Square size={14} />
              </IconButton>
            )}
            <IconButton label={t('Rotate')} onClick={() => rotate(true)}>
              <RotateCw size={16} />
            </IconButton>
            <IconButton label={t('Take picture')} onClick={() => void photo()}>
              <Camera size={16} />
            </IconButton>
            <IconButton label={s.recording ? t('Stop recording') : t('Record video')} aria-pressed={s.recording} className={cx('h-8 w-8', s.recording && 'bg-danger-bg text-danger')} onClick={() => void record()}>
              <Video size={16} />
            </IconButton>
            <IconButton label={t('Select element for the chat')} aria-pressed={picking} className={cx('h-8 w-8', picking && 'bg-accent-soft text-accent')} onClick={() => setPicking(!picking)}>
              <SquareDashedMousePointer size={16} />
            </IconButton>
          </div>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-y-auto bg-raised p-6">
          {showSetup ? (
            <Setup setup={setup.data!} first={settingUp} onCheck={recheck} onClose={missing ? undefined : () => setSettingUp(null)} />
          ) : (
            <div className="m-auto flex w-full max-w-[360px] flex-col items-center gap-3 text-center">
              {busy ? <Spinner /> : <Smartphone size={26} className="text-faint" />}
              <span className="text-[14px] font-medium text-ink">{busy ? t('Starting {device} …', { device: busy }) : t('No simulator open')}</span>
              <span className="text-[13px] text-muted">{busy ? t('The first start can take a minute.') : t('Choose a device, or let the agent build the app and open it here.')}</span>
              {error && <span className="text-[13px] text-danger">{error}</span>}
              {!busy && <Quick devices={devices.data?.filter((d) => !setup.data || (d.family === 'android' ? androidReady(setup.data) : iosReady(setup.data)))} onPick={(d) => void attach(d)} />}
              {!busy &&
                offers.map((p) => (
                  <Button key={p} size="sm" variant="ghost" onClick={() => setSettingUp(p)}>
                    {p === 'ios' ? t('Set up iPhone …') : t('Set up Android …')}
                  </Button>
                ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Pill({ children, testId }: { children: ReactNode; testId?: string }) {
  return (
    <span role="status" data-testid={testId} className="flex max-w-[90%] items-center gap-2 rounded-full border border-line bg-pop px-3 py-1.5 text-[12.5px] text-ink shadow-(--c-shadow-pop)">
      {children}
    </span>
  )
}

/** The few most obvious devices of each platform; all others are in the menu above. */
function Quick({ devices, onPick }: { devices: SimDevice[] | undefined; onPick: (d: SimDevice) => void }) {
  if (!devices) return <Spinner />
  const free = devices.filter((d) => !d.threadId && (d.family === 'iphone' || d.family === 'android') && (d.state === 'shutdown' || d.startedHere))
  const groups = [
    { name: 'iPhone', list: free.filter((d) => d.family === 'iphone').slice(0, 4) },
    { name: 'Android', list: free.filter((d) => d.family === 'android').slice(0, 4) }
  ].filter((g) => g.list.length)
  return (
    <div className="flex w-full flex-col gap-3 text-left">
      {groups.map((g) => (
        <div key={g.name} className="flex flex-col gap-1.5">
          {groups.length > 1 && <span className="px-1 text-xs text-muted">{g.name}</span>}
          <div className="flex flex-col overflow-hidden rounded-xl border border-line bg-surface">
            {g.list.map((d) => (
              <button key={d.udid} type="button" onClick={() => onPick(d)} className="flex items-center gap-2.5 border-b border-line-soft px-3 py-2 last:border-b-0 hover:bg-hover">
                <Smartphone size={14} className="flex-none text-muted" />
                <span className="min-w-0 flex-1 truncate text-left text-[13px] text-ink">{d.name}</span>
                <span className="flex-none text-xs text-muted">{d.runtime}</span>
              </button>
            ))}
          </div>
        </div>
      ))}
      {!groups.length && <span className="rounded-xl border border-line bg-surface px-3 py-2 text-[13px] text-muted">{t('No free simulator. Create one in Xcode under Window › Devices and Simulators, or in Android Studio in the Device Manager.')}</span>}
    </div>
  )
}

interface Step {
  done: boolean
  title: string
  text: string
  command?: string
}

function stepsOf(platform: SimPlatform, { ios, android }: SimSetup): Step[] {
  if (platform === 'ios')
    return [
      { done: ios.xcode, title: t('Install Xcode'), text: t('Free in the App Store. Open it once and accept the license.') },
      { done: ios.runtime, title: t('Install the iOS simulator'), text: t('In Xcode under Settings › Components, or with this command:'), command: 'xcodebuild -downloadPlatform iOS' },
      { done: ios.helper, title: t('Install Baguette'), text: t('Free helper program that transmits picture and input. With Homebrew:'), command: 'brew install baguette' }
    ]
  return [
    { done: !!android.sdk, title: t('Install Android Studio'), text: t('Free from developer.android.com/studio. Open it once; its setup assistant installs the Android SDK.') },
    { done: android.adb && android.emulator, title: t('Install platform tools and emulator'), text: t('In Android Studio under Settings › Languages & Frameworks › Android SDK › SDK Tools: “Android SDK Platform-Tools” and “Android Emulator”.') },
    { done: android.device, title: t('Create a virtual phone'), text: t('In Android Studio in the Device Manager, for example a Pixel. The system image is downloaded in the process.') }
  ]
}

function Setup({ setup, first, onCheck, onClose }: { setup: SimSetup; first: SimPlatform | null; onCheck: () => void; onClose?: () => void }) {
  const [platform, setPlatform] = useState<SimPlatform>(first ?? (setup.ios.supported ? 'ios' : 'android'))
  useEffect(() => {
    if (first) setPlatform(first)
  }, [first])
  const steps = stepsOf(platform, setup)
  const done = steps.every((x) => x.done)
  return (
    <div className="m-auto flex w-full max-w-[440px] flex-col gap-3" data-testid="simulator-setup">
      {setup.ios.supported && (
        <div role="tablist" aria-label={t('Platform', undefined, 'simulator')} className="flex self-start rounded-lg bg-raised2 p-0.5">
          {(['ios', 'android'] as const).map((p) => (
            <button key={p} type="button" role="tab" aria-selected={platform === p} onClick={() => setPlatform(p)} className={cx('h-7 rounded-md px-3 text-[13px]', platform === p ? 'bg-surface font-medium text-ink shadow-sm' : 'text-text2 hover:text-ink')}>
              {p === 'ios' ? 'iPhone' : 'Android'}
            </button>
          ))}
        </div>
      )}
      <span className="text-[15px] font-medium text-ink">{platform === 'ios' ? t('Set up the iPhone simulator') : t('Set up the Android emulator')}</span>
      <ol className="m-0 flex list-none flex-col gap-0 overflow-hidden rounded-xl border border-line bg-surface p-0">
        {steps.map((x, i) => (
          <li key={x.title} className="flex gap-3 border-b border-line-soft px-3.5 py-3 last:border-b-0">
            <span className={cx('mt-px flex h-5 w-5 flex-none items-center justify-center rounded-full text-[11px]', x.done ? 'bg-ok-bg text-ok' : 'border border-line3 text-muted')}>{x.done ? <Check size={12} /> : i + 1}</span>
            <span className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="text-[13px] font-medium text-ink">{x.title}</span>
              {!x.done && <span className="text-[12.5px] text-muted">{x.text}</span>}
              {!x.done && x.command && (
                <button type="button" title={t('Copy')} onClick={() => void navigator.clipboard.writeText(x.command!).then(() => toast.success(t('Copied')))} className="flex items-center gap-2 self-start rounded-md bg-raised2 px-2 py-1 font-mono text-[12px] text-ink hover:bg-active">
                  {x.command} <Copy size={12} className="text-muted" />
                </button>
              )}
            </span>
          </li>
        ))}
      </ol>
      {platform === 'android' && (
        <span className="text-xs text-muted">{setup.android.sdk ? t('Android SDK found in {path}', { path: setup.android.sdk }) : t('An SDK in another folder is found through the environment variable ANDROID_HOME.')}</span>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={onCheck}>
          {t('Check again')}
        </Button>
        {onClose && (
          <Button size="sm" variant={done ? 'primary' : 'ghost'} onClick={onClose}>
            {done ? t('Done') : t('Back', undefined, 'simulator')}
          </Button>
        )}
      </div>
    </div>
  )
}
