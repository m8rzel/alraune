import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { simPlatform, type SimPlatform } from '@shared/api/simulator'
import type { UiEvent } from '@shared/types'
import { internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { recheckOpenPermissionCards } from '../src/main/mcp/tools'
import { getGlobalPermissions, getPermissions, saveGlobalPermissions, savePermissions, setProjectLevel } from '../src/main/permissions/store'
import { permissionOutcome } from '@shared/permission-card'
import { answerDecision } from '../src/main/services/decisions'
import { MovingScreenError, type DriverDevice, type SimulatorDriver, type UiTree } from '../src/main/simulator/driver'
import { deleteSimGrant, listSimGrants } from '../src/main/simulator/grants-repo'
import { ALIVE_MS, createSimulatorRemote, FINGER_MS, SIM_STREAM_PREFIX, type PictureSink, type SimulatorRemote } from '../src/main/simulator/remote'
import * as sim from '../src/main/simulator/service'

const calls: string[] = []
let runs = 0
let shutdownFails = false
let list: DriverDevice[] = []
/** Platforms whose devices cannot be read right now */
let unread: SimPlatform[] = []
/** Runs whose device is not in the list although they go on */
let hiddenRuns: string[] = []
/** The screen keeps moving; true/false/null: what the device says about the cursor */
let moving: { secret: boolean | null } | null = null
let tree: UiTree
let onFrame: ((tag: number, data: Buffer) => void) | null = null
let preview: { image: (jpg: Buffer) => void; end: () => void } | null = null
const dev = (udid: string, name: string, state: DriverDevice['state'] = 'shutdown'): DriverDevice => ({ udid, name, state, runtime: 'iOS 27.2', family: 'iphone', boot: state === 'shutdown' ? null : `run-${++runs}` })
const set = (udid: string, state: DriverDevice['state']) => void (list = list.map((d) => (d.udid === udid ? { ...d, state, boot: state === 'shutdown' ? null : `run-${++runs}` } : d)))
/** Shut down and started again in Xcode, without this app noticing */
const restartElsewhere = (udid: string) => (set(udid, 'shutdown'), set(udid, 'booted'))
const bootOf = (udid: string) => list.find((d) => d.udid === udid)?.boot ?? null
const fake: SimulatorDriver = {
  setup: async () => ({ ios: { supported: true, xcode: true, runtime: true, helper: true, helperVersion: '0.6.0' }, android: { sdk: null, adb: false, emulator: false, device: false } }),
  list: async () => ({ devices: list.filter((d) => !unread.includes(simPlatform(d.udid)) && !hiddenRuns.includes(d.boot ?? '-')), unread, runs: hiddenRuns }),
  bootId: async (u) => bootOf(u),
  boot: async (u) => (calls.push(`boot ${u}`), set(u, 'booted'), true),
  ready: async () => undefined,
  shutdown: async (u, boot) => {
    if (bootOf(u) !== boot) return false
    if (shutdownFails) throw new Error('simctl')
    calls.push(`shutdown ${u}`)
    set(u, 'shutdown')
    return true
  },
  shutdownDetached: (r) => void calls.push(`quit ${r.filter((x) => bootOf(x.udid) === x.boot).map((x) => x.udid).join(',')}`),
  frame: async () => null,
  tree: async () => {
    if (moving) throw new MovingScreenError('keeps moving')
    return tree
  },
  secretFocus: async () => moving?.secret ?? null,
  size: async () => ({ width: 402, height: 874 }),
  inputBlocked: async () => false,
  repairInput: async () => void calls.push('repair'),
  input: async (_u, _s, i) => void calls.push(`input ${i.type}${'x' in i ? ` ${i.x},${i.y}` : ''}`),
  paste: async (_u, text) => void calls.push(`paste ${text}`),
  rotate: async (_u, o) => void calls.push(`rotate ${o}`),
  appearance: async () => undefined,
  screenshot: async () => Buffer.from('jpg'),
  stream: (_u, f) => ((onFrame = f), calls.push('stream'), { keyframe: () => void calls.push('keyframe'), stop: () => void calls.push('stream stop') }),
  preview: (_u, image, end) => ((preview = { image, end }), calls.push('preview'), { keyframe: () => undefined, stop: () => void calls.push('preview stop') }),
  record: () => ({ stop: async () => undefined }),
  appInfo: async (p) => ({ bundleId: 'demo.app', name: 'Demo', executable: 'Demo', simulator: !p.includes('Echt') }),
  install: async () => void calls.push('install'),
  launch: async (_u, b) => void calls.push(`launch ${b}`),
  openUrl: async (_u, url) => void calls.push(`url ${url}`),
  logs: async () => 'eins\nzwei',
  release: () => undefined
}

let answers: string[] = []
const questions: { text: string; options: string[] }[] = []
let projectId: string
let a: sim.SimScope
let b: sim.SimScope
const root = mkdtempSync(join(tmpdir(), 'leitstand-sim-'))

beforeAll(() => {
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-simdb-')), deviceName: 'Test' })
  projectId = getRepo().createProject({ name: 'Demo', path: root }).id
  const thread = (title: string) => ({ projectId, threadId: getRepo().createThread({ projectId, title, harness: 'claude-code', status: 'running' }).id })
  a = thread('Bauen')
  b = thread('Testen')
  mkdirSync(join(root, 'Demo.app'))
  mkdirSync(join(root, 'Echt.app'))
  sim.setSimulatorDriver(fake)
  internal.on('ui', (e: UiEvent) => {
    if (e.type !== 'decision.updated') return
    const d = getRepo().getDecision(e.decisionId)
    if (!d || d.status !== 'open') return
    questions.push({ text: d.question, options: d.options.map((o) => o.label) })
    const next = answers.shift()
    if (next) setTimeout(() => answerDecision(d.id, next), 0)
  })
})
afterAll(() => sim.setSimulatorDriver(null))
beforeEach(() => {
  sim.resetForTest()
  savePermissions(projectId, { network: 'ask', alwaysAsk: [], simulators: null })
  setProjectLevel(projectId, null)
  saveGlobalPermissions({ level: 'workspace', simulators: 'ask' })
  for (const g of listSimGrants(projectId)) deleteSimGrant(projectId, g.udid)
  calls.length = 0
  questions.length = 0
  answers = []
  shutdownFails = false
  unread = []
  hiddenRuns = []
  moving = null
  list = [dev('AAA', 'iPhone 18'), dev('BBB', 'iPhone 17'), dev('FFF', 'My iPhone', 'booted')]
  const at = (y: number) => ({ x: 20, y, width: 100, height: 40 })
  tree = {
    screen: { width: 402, height: 874, orientation: 'portrait' },
    root: { role: 'AXApplication', label: 'Demo', frame: { x: 0, y: 0, width: 402, height: 874 }, children: [{ role: 'AXButton', label: 'Weiter', frame: at(100), children: [] }, { role: 'AXTextField', label: 'Name', frame: at(200), children: [] }] }
  }
})

describe('Android next to the iPhone', () => {
  const pixel = 'avd:Pixel_9:1a2b3c4d'
  beforeEach(() => void (list = [...list, { ...dev(pixel, 'Pixel 9'), runtime: 'Android 17', family: 'android' }]))

  it('without a wish it is an iPhone, with one an Android device, also instead of the open one', async () => {
    answers = ['o1', 'o1']
    expect(await sim.agentOpen(a, undefined)).toContain('Opened: iPhone')
    expect(await sim.agentOpen(a, undefined, undefined, 'android')).toMatch(/Opened: Pixel 9[^]*\.apk/)
    expect(sim.session(a.threadId)?.device).toMatchObject({ udid: pixel, family: 'android' })
    // Another platform is never taken by mistake
    await expect(sim.agentOpen(a, 'Pixel 9', undefined, 'ios')).rejects.toThrow('no simulator')
  })
  it('without any iPhone it is the Android device', async () => {
    list = list.filter((d) => d.udid === pixel)
    answers = ['o1']
    expect(await sim.agentOpen(a, undefined)).toContain('Pixel 9')
  })
  it('an own Android device that is on is not taken for an iPhone', async () => {
    await sim.attach(b, pixel)
    await sim.detach(b.threadId)
    answers = ['o1']
    expect(await sim.agentOpen(a, undefined)).toContain('Opened: iPhone')
  })
  it('installs one .apk file after the question of the project, and has the buttons of its system', async () => {
    savePermissions(projectId, { alwaysAsk: ['adb -s'] })
    writeFileSync(join(root, 'demo.apk'), 'x')
    writeFileSync(join(root, 'demo.aab'), 'x')
    answers = ['o2']
    await sim.agentOpen(a, 'Pixel 9')
    await expect(sim.agentRun(a, 'Demo.app')).rejects.toThrow('.apk')
    await expect(sim.agentRun(a, 'demo.aab')).rejects.toThrow('.aab')
    const run = sim.agentRun(a, 'demo.apk')
    while (questions.length < 2) await new Promise((r) => setTimeout(r, 5))
    const installedBefore = calls.includes('install')
    answerDecision(getRepo().listDecisions(projectId).find((d) => d.status === 'open')!.id, 'o1')
    await run
    expect(installedBefore).toBe(false)
    expect(JSON.stringify(getRepo().listDecisions(projectId))).toContain('install -r -t')
    expect(calls.filter((c) => /install|launch/.test(c))).toEqual(['install', 'launch demo.app'])
    expect(await sim.agentButton(a, 'back')).toBe('Pressed: back')
    await expect(sim.agentButton(a, 'action')).rejects.toThrow('no action button')
    await sim.attach(b, 'AAA')
  })
  it('an iPhone has no back button', async () => {
    answers = ['o1']
    await sim.agentOpen(a, 'iPhone 18')
    await expect(sim.agentButton(a, 'back')).rejects.toThrow('no back button')
  })
  it('a platform that cannot be read for a moment does not lose the runs started here', async () => {
    await sim.attach(a, pixel)
    await sim.detach(a.threadId)
    unread = ['android']
    await sim.devices()
    // Also not after a crash: the stored runs stay
    sim.resetForTest()
    await sim.adoptStarted()
    unread = []
    expect((await sim.devices()).find((d) => d.udid === pixel)?.startedHere).toBe(true)
    await sim.shutdown(pixel)
    expect(calls).toContain(`shutdown ${pixel}`)
  })
  it('a device that is missing from the list while its run goes on stays ours', async () => {
    await sim.attach(a, pixel)
    await sim.detach(a.threadId)
    hiddenRuns = [bootOf(pixel)!]
    await sim.devices()
    sim.resetForTest()
    await sim.adoptStarted()
    hiddenRuns = []
    expect((await sim.devices()).find((d) => d.udid === pixel)?.startedHere).toBe(true)
  })
  it('a screen that keeps moving opens, and can be operated by points unless the cursor is in a password field', async () => {
    moving = { secret: false }
    answers = ['o1']
    expect(await sim.agentOpen(a, 'Pixel 9')).toContain('Opened')
    expect(await sim.agentTap(a, { x: 50, y: 60 })).toContain('Sent a tap')
    expect(await sim.agentType(a, { text: 'abc' })).toContain('Typed')
    calls.length = 0
    for (const secret of [true, null]) {
      moving = { secret }
      await expect(sim.agentTap(a, { x: 50, y: 60 })).rejects.toThrow(secret ? 'password' : 'keeps moving')
      await expect(sim.agentType(a, { text: 'abc' })).rejects.toThrow(secret ? 'password' : 'keeps moving')
    }
    expect(calls.filter((c) => /input|paste/.test(c))).toEqual([])
  })
  it('types nothing when the device reports a password field, also if no element has the focus', async () => {
    answers = ['o1']
    await sim.agentOpen(a, 'Pixel 9')
    tree = { ...tree, secretFocus: true }
    await expect(sim.agentType(a, { text: 'abc' })).rejects.toThrow('password field')
    // Nor key by key on the on-screen keyboard
    await expect(sim.agentTap(a, { x: 100, y: 800 })).rejects.toThrow('password field')
    expect(calls.some((c) => /paste|input/.test(c))).toBe(false)
  })
  it('takes the Android device by itself when only Android is set up, and offers the phone no iPhones then', async () => {
    const all = await fake.setup()
    const setup = vi.spyOn(fake, 'setup').mockResolvedValue({ ios: { ...all.ios, helper: false }, android: { sdk: '/sdk', adb: true, emulator: true, device: true } })
    const remote = createSimulatorRemote({ enabled: () => true })
    answers = ['o1']
    expect(await sim.agentOpen(a, undefined)).toContain('Pixel 9')
    expect(new Set((await remote.state(a.threadId)).devices.map((d) => d.platform))).toEqual(new Set(['android']))
    setup.mockRestore()
    remote.shutdown()
  })
  it('shows the phone both systems and tells them apart; a drawn frame stays on the computer', async () => {
    const remote = createSimulatorRemote({ enabled: () => true })
    const frame = vi.spyOn(fake, 'frame').mockResolvedValue({ width: 441, height: 945, screen: { x: 15, y: 11, width: 411, height: 923 }, cornerRadius: 38, image: 'data:image/svg+xml;base64,AA', buttons: [] })
    await sim.attach(a, pixel)
    const state = await remote.state(a.threadId)
    expect(state.session).toMatchObject({ platform: 'android', frame: { cornerRadius: 38 } })
    expect(state.devices.map((d) => d.platform)).toContain('ios')
    expect(remote.frame(a.threadId)).toBeNull()
    frame.mockRestore()
    remote.shutdown()
  })
  it('without Xcode, but with an Android SDK the iPhone app can go on', async () => {
    const all = await fake.setup()
    const remote = createSimulatorRemote({ enabled: () => true })
    const setup = vi.spyOn(fake, 'setup').mockResolvedValue({ ios: { ...all.ios, xcode: false }, android: { sdk: '/sdk', adb: true, emulator: true, device: true } })
    expect(await remote.state(a.threadId)).toMatchObject({ available: true, missing: null })
    expect(await sim.agentDevices(a)).toMatch(/Pixel 9[^]*iPhone simulator not set up/)
    setup.mockRestore()
    remote.shutdown()
  })
  it('Windows and Linux get the tools as soon as there is an SDK, a Mac always', () => {
    for (const p of ['win32', 'linux'] as const) {
      expect(sim.simulatorToolsAvailable(projectId, p, () => false)).toBe(false)
      expect(sim.simulatorToolsAvailable(projectId, p, () => true)).toBe(true)
    }
    expect(sim.simulatorToolsAvailable(projectId, 'darwin', () => false)).toBe(true)
  })
})

describe('permission per device', () => {
  it('asks before the first use, "always" is stored and revoking applies at once', async () => {
    answers = ['o2']
    expect(await sim.agentOpen(a, 'iPhone 18')).toContain('402×874')
    expect(questions[0].text).toContain('Thread „Bauen“ möchte den Simulator iPhone 18 (iOS 27.2) bedienen.')
    expect(questions[0].options).toEqual(['Einmal erlauben', 'Immer für dieses Projekt erlauben', 'Immer für alle Projekte erlauben', 'Ablehnen'])
    expect(listSimGrants(projectId).map((g) => g.udid)).toEqual(['AAA'])
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions).toHaveLength(1)
    sim.revoke(projectId, 'AAA')
    answers = ['o4']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
    expect(questions).toHaveLength(2)
  })
  it('"deny" starts nothing', async () => {
    answers = ['o4']
    await expect(sim.agentOpen(a, 'iPhone 18')).rejects.toThrow(/denied/)
    expect(calls).toEqual([])
  })
  it('a device started elsewhere is asked for every time, without "always", and is never picked by itself', async () => {
    answers = ['o1']
    await sim.agentOpen(a, 'My iPhone')
    expect(questions[0].options).toHaveLength(2)
    expect(questions[0].text).toContain('außerhalb von')
    await sim.agentClose(a)
    answers = ['o2']
    await expect(sim.agentOpen(a, 'My iPhone')).rejects.toThrow(/denied/)
    answers = ['o1']
    expect(await sim.agentOpen(b, undefined)).toContain('iPhone 18')
  })
  it('"once" ends with the release of the device', async () => {
    answers = ['o1']
    await sim.agentOpen(a, 'iPhone 18')
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions).toHaveLength(1)
    await sim.agentClose(a)
    answers = ['o4']
    await expect(sim.agentOpen(a, 'iPhone 18')).rejects.toThrow(/denied/)
  })
  it('a device opened by the user is not free for the agent', async () => {
    await sim.attach(a, 'AAA')
    answers = ['o4']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
    expect(calls.filter((c) => c.startsWith('input'))).toEqual([])
  })
})

describe('simulators: ask or allow', () => {
  const openCards = () => getRepo().db.prepare("SELECT id FROM decisions WHERE status = 'open' AND project_id = ?").all(projectId) as { id: string }[]
  const waitCards = async (n: number) => {
    for (let i = 0; i < 100 && openCards().length < n; i++) await new Promise((r) => setTimeout(r, 5))
    expect(openCards()).toHaveLength(n)
    return openCards().map((x) => getRepo().getDecision(x.id)!)
  }

  it('asks by default, also without or with unreadable stored values', () => {
    getRepo().setSetting('permissions.global', { level: 'workspace' })
    expect(getGlobalPermissions().simulators).toBe('ask')
    getRepo().setSetting('permissions.global', { level: 'workspace', simulators: 'yes' })
    expect(getGlobalPermissions().simulators).toBe('ask')
  })
  it('allowed globally: no card, and switching back applies from the next step', async () => {
    saveGlobalPermissions({ simulators: 'allow' })
    await sim.agentOpen(a, 'iPhone 18')
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions).toHaveLength(0)
    expect(listSimGrants(projectId)).toEqual([])
    saveGlobalPermissions({ simulators: 'ask' })
    answers = ['o4']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
    expect(questions).toHaveLength(1)
  })
  it('covers the Android emulator too', async () => {
    list = [...list, { ...dev('avd:Pixel_9:1a2b3c4d', 'Pixel 9'), runtime: 'Android 17', family: 'android' }]
    saveGlobalPermissions({ simulators: 'allow' })
    expect(await sim.agentOpen(a, undefined, undefined, 'android')).toContain('Opened: Pixel 9')
    expect(questions).toHaveLength(0)
  })
  it('a project can differ in both directions', async () => {
    saveGlobalPermissions({ simulators: 'allow' })
    savePermissions(projectId, { simulators: 'ask' })
    answers = ['o4']
    await expect(sim.agentOpen(a, 'iPhone 18')).rejects.toThrow(/denied/)
    saveGlobalPermissions({ simulators: 'ask' })
    savePermissions(projectId, { simulators: 'allow' })
    await sim.agentOpen(a, 'iPhone 18')
    expect(questions).toHaveLength(1)
  })
  it.each(['global', 'project'])('"Unrestricted" (%s) does not ask, even if set to ask', async (where) => {
    if (where === 'global') saveGlobalPermissions({ level: 'free' })
    else setProjectLevel(projectId, 'free')
    savePermissions(projectId, { simulators: 'ask' })
    await sim.agentOpen(a, 'iPhone 18')
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions).toHaveLength(0)
  })
  it('a device started elsewhere asks every time in spite of everything, no change answers its card, and it is never shut down', async () => {
    saveGlobalPermissions({ level: 'free', simulators: 'allow' })
    savePermissions(projectId, { simulators: 'allow' })
    for (let i = 1; i <= 2; i++) {
      const p = sim.agentOpen(a, 'My iPhone')
      const [card] = await waitCards(1)
      expect(card.options.map((o) => o.label)).toEqual(['Einmal erlauben', 'Ablehnen'])
      expect(recheckOpenPermissionCards()).toBe(0)
      answerDecision(card.id, 'o1')
      await p
      expect(questions).toHaveLength(i)
      await sim.agentClose(a)
    }
    await sim.reapIdle(Date.now() + 10 * sim.IDLE_MS)
    sim.quit()
    expect(calls.filter((c) => /shutdown|quit \w/.test(c))).toEqual([])
  })
  it('an own device restarted elsewhere asks again although simulators are allowed', async () => {
    saveGlobalPermissions({ simulators: 'allow' })
    await sim.agentOpen(a, 'iPhone 18')
    restartElsewhere('AAA')
    answers = ['o2']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
    expect(questions[0].text).toContain('außerhalb von')
  })
  it('a device started elsewhere while its card is open is not opened when a change answers the card', async () => {
    const p = sim.agentOpen(a, 'iPhone 18').catch((e: Error) => e)
    await waitCards(1)
    set('AAA', 'booted')
    saveGlobalPermissions({ simulators: 'allow' })
    expect(recheckOpenPermissionCards()).toBe(1)
    expect(String(await p)).toMatch(/woanders|anderswo|außerhalb|elsewhere/)
    expect(sim.session(a.threadId)).toBeNull()
    expect(calls).toEqual([])
  })
  it('network denied while the card is open: "allow" starts nothing', async () => {
    const p = sim.agentOpen(a, 'iPhone 18').catch((e: Error) => e)
    const [card] = await waitCards(1)
    savePermissions(projectId, { network: 'deny' })
    answerDecision(card.id, 'o1')
    expect(String(await p)).toMatch(/Network access is denied/)
    expect(calls).toEqual([])
  })
  it('password fields and a denied network stay blocked', async () => {
    saveGlobalPermissions({ level: 'free', simulators: 'allow' })
    await sim.agentOpen(a, 'iPhone 18')
    tree.root.children = [{ role: 'AXSecureTextField', label: 'Passwort', frame: { x: 20, y: 200, width: 100, height: 40 }, children: [] }]
    await sim.agentSnapshot(a)
    await expect(sim.agentType(a, { text: 'geheim', ref: 'e1' })).rejects.toThrow(/password field/)
    expect(calls.some((c) => c.startsWith('paste'))).toBe(false)
    savePermissions(projectId, { network: 'deny' })
    await expect(sim.agentTap(a, { x: 60, y: 120 })).rejects.toThrow(/Network access is denied/)
  })
  it('"for all projects" on the card is stored globally and answers other open cards, but not the one of a device started elsewhere', async () => {
    savePermissions(projectId, { simulators: 'ask' })
    const other = getRepo().createProject({ name: 'Andere', path: root }).id
    const c = { projectId: other, threadId: getRepo().createThread({ projectId: other, title: 'Drüben', harness: 'claude-code', status: 'running' }).id }
    const first = sim.agentOpen(a, 'iPhone 18')
    const foreign = sim.agentOpen(b, 'My iPhone').catch((e: Error) => e)
    // A thread of another project waits as well
    const second = sim.agentOpen(c, 'iPhone 17').catch((e: Error) => e)
    const cards = await waitCards(2)
    for (let i = 0; i < 100 && questions.length < 3; i++) await new Promise((r) => setTimeout(r, 5))
    const card = cards.find((d) => d.meta?.simulator === 'AAA')!
    expect(['o1', 'o2', 'o3', 'o4'].map((answer) => permissionOutcome({ options: card.options, status: 'answered', answer }))).toEqual(['allowed', 'allowed', 'allowed', 'denied'])
    answerDecision(card.id, 'o3')
    expect(await first).toContain('Opened: iPhone 18')
    // Its own card is gone too: it opens, or the computer has no room for another device
    expect(String(await second)).toMatch(/Opened: iPhone 17|Simulatoren/)
    expect(getGlobalPermissions().simulators).toBe('allow')
    expect(getPermissions(projectId).simulators).toBeNull()
    expect(listSimGrants(projectId)).toEqual([])
    const [left] = await waitCards(1)
    expect(left.meta).toMatchObject({ simulator: 'FFF', simulatorForeign: true })
    answerDecision(left.id, 'o2')
    expect(String(await foreign)).toMatch(/denied/)
  })
  it('a card answered by a change is no "once": switching back asks again', async () => {
    const p = sim.agentOpen(a, 'iPhone 18')
    await waitCards(1)
    savePermissions(projectId, { network: 'deny' })
    saveGlobalPermissions({ simulators: 'allow' })
    expect(recheckOpenPermissionCards()).toBe(0)
    savePermissions(projectId, { network: 'ask' })
    expect(recheckOpenPermissionCards()).toBe(1)
    await p
    saveGlobalPermissions({ simulators: 'ask' })
    answers = ['o4']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
  })
})

describe('devices and threads', () => {
  it('one thread per device, one device per thread', async () => {
    await sim.attach(a, 'AAA')
    await expect(sim.attach(b, 'AAA')).rejects.toThrow(/Bauen/)
    await sim.attach(a, 'BBB')
    expect(sim.session(a.threadId)?.device.udid).toBe('BBB')
    await sim.attach(b, 'AAA')
    expect((await sim.devices()).find((d) => d.udid === 'AAA')).toMatchObject({ threadId: b.threadId, startedHere: true })
  })
  it('does not start more devices than the Mac can take', async () => {
    expect([sim.deviceLimit(8 * 1024 ** 3), sim.deviceLimit(64 * 1024 ** 3), sim.deviceLimit(1)]).toEqual([1, 8, 1])
    list = [dev('AAA', 'iPhone 18'), ...Array.from({ length: sim.deviceLimit() }, (_, i) => dev(`R${i}`, `R${i}`, 'booted'))]
    await expect(sim.attach(a, 'AAA')).rejects.toThrow(/Simulatoren/)
    expect(calls).toEqual([])
  })
  it('shuts down only its own devices, after a while and at quit', async () => {
    await sim.attach(a, 'AAA')
    await sim.attach(b, 'FFF')
    const now = Date.now()
    await sim.reapIdle(now + sim.IDLE_MS + 1000)
    expect(sim.session(a.threadId)).toBeNull()
    expect(sim.session(b.threadId)).toBeNull()
    await sim.reapIdle(now + sim.IDLE_MS * 2)
    expect(calls.filter((c) => c.startsWith('shutdown'))).toEqual(['shutdown AAA'])
    await sim.attach(a, 'BBB')
    sim.quit()
    expect(calls.at(-1)).toBe('quit BBB')
  })
  it('streams only while somebody watches and gives the second viewer a complete start', async () => {
    await sim.attach(a, 'AAA')
    const got: string[] = []
    const [k1, k2] = [{}, {}]
    sim.watch(a.threadId, k1, { send: (tag) => got.push(`1:${tag}`) })
    onFrame!(1, Buffer.from('cfg'))
    sim.watch(a.threadId, k2, { send: (tag) => got.push(`2:${tag}`) })
    expect(got).toEqual(['1:1', '2:1'])
    expect(calls).toContain('keyframe')
    sim.unwatch(a.threadId, k1)
    expect(calls).not.toContain('stream stop')
    sim.unwatchAll(k2)
    expect(calls).toContain('stream stop')
  })
})

describe('devices started elsewhere', () => {
  const later = (n: number) => Date.now() + sim.IDLE_MS + n * 60_000
  it('never shuts down a device that was restarted elsewhere, neither idle nor at quit', async () => {
    await sim.attach(a, 'AAA')
    await sim.detach(a.threadId)
    await sim.reapIdle(later(0))
    restartElsewhere('AAA')
    await sim.reapIdle(later(30))
    expect((await sim.devices()).find((d) => d.udid === 'AAA')).toMatchObject({ state: 'booted', startedHere: false })
    sim.quit()
    expect(calls.filter((c) => /shutdown|quit \w/.test(c))).toEqual([])
  })
  it('also when the restart happens unnoticed right before quitting', async () => {
    await sim.attach(a, 'AAA')
    restartElsewhere('AAA')
    sim.quit()
    expect(calls.at(-1)).toBe('quit ')
  })
  it('keeps responsibility for its own device when shutting down failed once', async () => {
    await sim.attach(a, 'AAA')
    await sim.detach(a.threadId)
    shutdownFails = true
    await sim.reapIdle(later(0))
    await sim.reapIdle(later(10))
    shutdownFails = false
    await sim.reapIdle(later(20))
    await sim.reapIdle(later(30))
    expect(calls).toContain('shutdown AAA')
  })
  it('the menu does not shut it down either', async () => {
    await sim.attach(a, 'FFF')
    await expect(sim.shutdown('FFF')).rejects.toThrow(/außerhalb/)
    expect(calls).not.toContain('shutdown FFF')
    expect(sim.session(a.threadId)).not.toBeNull()
  })
  it('starts the waiting time again when the device was used in between', async () => {
    const t0 = Date.now()
    await sim.attach(a, 'AAA')
    await sim.detach(a.threadId)
    await sim.reapIdle(t0)
    await sim.attach(a, 'AAA')
    await sim.detach(a.threadId)
    await sim.reapIdle(t0 + sim.KEEP_MS + 1000)
    expect(calls).not.toContain('shutdown AAA')
    await sim.reapIdle(t0 + sim.KEEP_MS * 2 + 2000)
    expect(calls).toContain('shutdown AAA')
  })
  it('asks the agent also when the user has opened a foreign device in the tab', async () => {
    await sim.attach(a, 'FFF')
    answers = ['o1']
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions[0].options).toHaveLength(2)
    expect(questions[0].text).toContain('außerhalb von')
    expect(listSimGrants(projectId)).toEqual([])
  })
  it('a device that somebody else starts a moment earlier is not ours', async () => {
    const orig = fake.boot
    fake.boot = async (u) => (set(u, 'booted'), false)
    await sim.attach(a, 'AAA')
    expect(sim.session(a.threadId)?.device.startedHere).toBe(false)
    answers = ['o1']
    await expect(sim.agentOpen(b, 'iPhone 17')).rejects.toThrow(/woanders gestartet/)
    fake.boot = orig
    sim.quit()
    expect(calls.at(-1)).toBe('quit ')
  })
  it('asks without "always" after a restart elsewhere and ignores an old permission', async () => {
    answers = ['o2']
    await sim.agentOpen(a, 'iPhone 18')
    expect(listSimGrants(projectId)).toHaveLength(1)
    restartElsewhere('AAA')
    answers = ['o1']
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions[1].options).toHaveLength(2)
    expect(questions[1].text).toContain('außerhalb von')
    await sim.agentTap(a, { label: 'Weiter' })
    expect(questions).toHaveLength(2)
    restartElsewhere('AAA')
    answers = ['o2']
    await expect(sim.agentTap(a, { label: 'Weiter' })).rejects.toThrow(/denied/)
  })
  it('a device that somebody else is just starting does not become ours', async () => {
    set('AAA', 'booting')
    setTimeout(() => (list = list.map((d) => (d.udid === 'AAA' ? { ...d, state: 'booted' as const } : d))), 50)
    await sim.attach(a, 'AAA')
    expect(sim.session(a.threadId)?.device.startedHere).toBe(false)
    expect(calls).not.toContain('boot AAA')
  })
  it('takes over its own devices after a crash, but only the same run', async () => {
    await sim.attach(a, 'AAA')
    await sim.attach(b, 'BBB')
    const saved = getRepo().getSetting('simulator.startedRuns', {})
    sim.resetForTest()
    getRepo().setSetting('simulator.startedRuns', saved)
    restartElsewhere('BBB')
    await sim.adoptStarted()
    expect((await sim.devices()).filter((d) => d.startedHere).map((d) => d.udid)).toEqual(['AAA'])
  })
})

describe('changes while a step is waiting', () => {
  const deleteThread = (id: string) => void getRepo().db.prepare('DELETE FROM threads WHERE id = ?').run(id)
  const waitFor = async (n: number) => {
    while (questions.length < n) await new Promise((r) => setTimeout(r, 5))
    return getRepo().listDecisions(projectId).find((d) => d.status === 'open')!
  }
  it('installs nothing on the old device when the user switched meanwhile', async () => {
    answers = ['o2']
    await sim.agentOpen(a, 'iPhone 18')
    savePermissions(projectId, { alwaysAsk: ['simctl install'] })
    const run = sim.agentRun(a, 'Demo.app')
    const card = await waitFor(2)
    await sim.attach(a, 'BBB')
    await sim.attach(b, 'AAA')
    answerDecision(card.id, 'o1')
    await expect(run).rejects.toThrow(/closed or changed/)
    expect(calls).not.toContain('install')
  })
  it('a parallel step does not smuggle a restarted device past its card', async () => {
    answers = ['o2']
    await sim.agentOpen(a, 'iPhone 18')
    savePermissions(projectId, { alwaysAsk: ['simctl install'] })
    const run = sim.agentRun(a, 'Demo.app')
    const install = await waitFor(2)
    restartElsewhere('AAA')
    const snap = sim.agentSnapshot(a)
    await waitFor(3)
    answerDecision(install.id, 'o1')
    await expect(run).rejects.toThrow(/restarted/)
    expect(calls).not.toContain('install')
    answerDecision(getRepo().listDecisions(projectId).find((d) => d.status === 'open')!.id, 'o2')
    await expect(snap).rejects.toThrow(/denied/)
  })
  it('sim_open does not take away what the user has opened meanwhile', async () => {
    const open = sim.agentOpen(a, 'iPhone 18')
    const card = await waitFor(1)
    await sim.attach(a, 'BBB')
    answerDecision(card.id, 'o1')
    await expect(open).rejects.toThrow(/another simulator/)
    expect(sim.session(a.threadId)?.device.udid).toBe('BBB')
  })
  it('sim_open also respects a device the user has chosen that is still starting', async () => {
    const orig = fake.ready
    fake.ready = () => new Promise((r) => setTimeout(r, 60))
    const mine = sim.attach(a, 'BBB')
    answers = ['o1']
    await expect(sim.agentOpen(a, 'iPhone 18')).rejects.toThrow(/another simulator/)
    fake.ready = orig
    await mine
    expect(sim.session(a.threadId)?.device.udid).toBe('BBB')
    expect(calls).not.toContain('boot AAA')
    // With nothing in between the agent may change the device
    answers = ['o1']
    await sim.agentOpen(a, 'iPhone 18')
    expect(sim.session(a.threadId)?.device.udid).toBe('AAA')
  })
  it('taps nowhere when the device was switched while its own card was open', async () => {
    await sim.attach(a, 'AAA')
    const tap = sim.agentTap(a, { label: 'Weiter' })
    const card = await waitFor(1)
    await sim.attach(a, 'BBB')
    answerDecision(card.id, 'o1')
    await expect(tap).rejects.toThrow(/closed or changed/)
    expect(calls.filter((c) => c.startsWith('input'))).toEqual([])
  })
  it('does not shut down a device that a thread opens while another one is shutting down', async () => {
    await sim.attach(a, 'AAA')
    await sim.attach(b, 'BBB')
    await sim.detach(a.threadId)
    await sim.detach(b.threadId)
    const t0 = Date.now()
    await sim.reapIdle(t0)
    const orig = fake.shutdown
    let open: Promise<unknown> | null = null
    // While AAA shuts down, a thread asks for BBB
    fake.shutdown = async (u, boot) => {
      open ??= sim.attach(b, 'BBB')
      await new Promise((r) => setTimeout(r, 30))
      return orig(u, boot)
    }
    await sim.reapIdle(t0 + sim.KEEP_MS + 1000)
    fake.shutdown = orig
    await open
    expect(sim.session(b.threadId)).not.toBeNull()
    expect(calls.filter((c) => c.startsWith('shutdown'))).toEqual(['shutdown AAA'])
    expect(calls.filter((c) => c === 'boot BBB')).toHaveLength(1)
  })
  it('the hint stays until the step has ended', async () => {
    answers = ['o2']
    await sim.agentOpen(a, 'iPhone 18')
    let finish!: () => void
    const orig = fake.install
    fake.install = () => new Promise((r) => (finish = r))
    const run = sim.agentRun(a, 'Demo.app')
    await new Promise((r) => setTimeout(r, 3400))
    expect(sim.session(a.threadId)?.agentStep).toBe('startet die App')
    finish()
    fake.install = orig
    await run
    await new Promise((r) => setTimeout(r, 3200))
    expect(sim.session(a.threadId)?.agentStep).toBeNull()
  }, 12_000)
  it('a deleted thread gives its device back, also when it is deleted during the start', async () => {
    const gone = (title: string) => ({ projectId, threadId: getRepo().createThread({ projectId, title, harness: 'claude-code', status: 'running' }).id })
    const c = gone('Weg')
    await sim.attach(c, 'AAA')
    deleteThread(c.threadId)
    sim.dropOrphans()
    expect((await sim.devices()).find((d) => d.udid === 'AAA')?.threadId).toBeNull()
    const e = gone('Auch weg')
    const orig = fake.ready
    fake.ready = async () => deleteThread(e.threadId)
    await expect(sim.attach(e, 'BBB')).rejects.toThrow(/Thread/)
    fake.ready = orig
    expect(sim.session(e.threadId)).toBeNull()
    expect((await sim.devices()).find((d) => d.udid === 'BBB')).toMatchObject({ threadId: null, startedHere: true })
  })
})

describe('agent steps', () => {
  beforeEach(async () => {
    answers = ['o2']
    await sim.agentOpen(a, 'iPhone 18')
    calls.length = 0
  })
  it('a ref follows its element and is not tapped blindly when it is gone', async () => {
    expect(await sim.agentSnapshot(a)).toContain('Weiter')
    tree.root.children[0].frame.y = 300
    await sim.agentTap(a, { ref: 'e1' })
    expect(calls).toEqual(['input tap 70,320'])
    tree.root.children.shift()
    await expect(sim.agentTap(a, { ref: 'e1' })).rejects.toThrow(/not on the screen/)
    await expect(sim.agentTap(a, { x: 999, y: 1 })).rejects.toThrow(/Outside/)
  })
  it('never types into password fields, also not via the focus', async () => {
    const field = tree.root.children[1]
    Object.assign(field, { subrole: 'AXSecureTextField', focused: true })
    await sim.agentSnapshot(a)
    await expect(sim.agentType(a, { text: 'x', ref: 'e2' })).rejects.toThrow(/password/)
    await expect(sim.agentType(a, { text: 'x' })).rejects.toThrow(/password/)
    expect(calls.filter((c) => c.startsWith('paste'))).toEqual([])
  })
  it('uses no on-screen keyboard while the cursor is in a password field', async () => {
    Object.assign(tree.root.children[1], { subrole: 'AXSecureTextField', focused: true })
    await expect(sim.agentTap(a, { x: 200, y: 700 })).rejects.toThrow(/password/)
    await expect(sim.agentSwipe(a, { from: { x: 40, y: 700 }, to: { x: 200, y: 700 } })).rejects.toThrow(/password/)
    expect(calls).toEqual([])
    // Something described behind the keyboard changes nothing, neither by point nor by name
    tree.root.children.push({ role: 'AXCell', label: 'Zeile', frame: { x: 0, y: 650, width: 402, height: 120 }, children: [] })
    await expect(sim.agentTap(a, { x: 200, y: 700 })).rejects.toThrow(/password/)
    await expect(sim.agentTap(a, { label: 'Zeile' })).rejects.toThrow(/password/)
    const ref = (await sim.agentSnapshot(a)).match(/(e\d+) \S+ "Zeile"/)![1]
    await expect(sim.agentType(a, { ref, text: 'x' })).rejects.toThrow(/password/)
    await expect(sim.agentSwipe(a, { ref, direction: 'left' })).rejects.toThrow(/password/)
    expect(calls).toEqual([])
    tree.screen.orientation = 'landscape-left'
    await expect(sim.agentTap(a, { x: 60, y: 120 })).rejects.toThrow(/password/)
    tree.screen.orientation = 'portrait'
    // A button at the top, for example "Next", still works
    await sim.agentTap(a, { x: 60, y: 120 })
    expect(calls).toEqual(['input tap 60,120'])
  })
  it('a tap on a point does not renumber the refs the agent knows', async () => {
    await sim.agentSnapshot(a)
    tree.root.children.unshift({ role: 'AXButton', label: 'Hinweis', frame: { x: 0, y: 40, width: 402, height: 30 }, children: [] })
    await sim.agentTap(a, { x: 300, y: 500 })
    await sim.agentTap(a, { ref: 'e1' })
    expect(calls.at(-1)).toBe('input tap 70,120')
  })
  it('installs only simulator builds, under the same rules as a command', async () => {
    await expect(sim.agentRun(a, 'Fehlt.app')).rejects.toThrow(/not a built app/)
    await expect(sim.agentRun(a, 'Echt.app')).rejects.toThrow(/real iPhone/)
    savePermissions(projectId, { alwaysAsk: ['simctl install'] })
    answers = ['o1']
    const before = questions.length
    expect(await sim.agentRun(a, 'Demo.app')).toContain('demo.app')
    expect(questions.length).toBe(before + 1)
    expect(calls).toEqual(['install', 'launch demo.app'])
  })
  it('opens no files and respects a blocked network', async () => {
    await expect(sim.agentOpenUrl(a, 'file:///etc/passwd')).rejects.toThrow(/not opened/)
    savePermissions(projectId, { network: 'deny' })
    await expect(sim.agentOpenUrl(a, 'https://example.com')).rejects.toThrow()
    expect(calls).toEqual([])
  })
  it('steps between tool calls share one card', () => {
    const cards = () => getRepo().listMessages(projectId, a.threadId).filter((m) => m.kind === 'activity' && m.meta?.activity === 'simulator')
    const n = cards().length
    getRepo().addMessage({ projectId, threadId: a.threadId, role: 'thread', kind: 'tool_use', content: 'sim_snapshot' })
    return sim.agentSnapshot(a).then(() => expect(cards()).toHaveLength(n))
  })
})

describe('iPhone app', () => {
  let enabled = true
  let remote: SimulatorRemote
  const sink = () => {
    const on: Record<string, (() => void)[]> = {}
    const out = { status: 0, body: '', destroyed: false, writableLength: 0, fire: (e: string) => on[e]?.forEach((f) => f()) }
    const res: PictureSink = {
      get writableLength() {
        return out.writableLength
      },
      writeHead: (s) => void (out.status = s),
      write: (d) => void (out.body += d.toString()),
      end: (d) => void (out.body += d ?? ''),
      destroy: () => void (out.destroyed = true),
      on: (e, f) => void (on[e] ??= []).push(f)
    }
    return { out, res }
  }
  const watch = async (threadId = a.threadId, node = 'phone') => {
    const s = sink()
    await remote.stream((await remote.ticket(threadId, node)).path, node, s.res)
    return s.out
  }
  beforeEach(() => {
    enabled = true
    preview = null
    remote = createSimulatorRemote({ enabled: () => enabled })
  })
  afterEach(() => {
    remote.shutdown()
    vi.useRealTimers()
  })

  it('opens devices that are off or its own, but none that were started elsewhere', async () => {
    remote.open(a.threadId, 'FFF')
    await vi.waitFor(async () => expect((await remote.state(a.threadId)).error).toContain('außerhalb'))
    expect((await remote.state(a.threadId)).devices.find((d) => d.udid === 'FFF')?.blocked).toBe('elsewhere')
    remote.open(a.threadId, 'AAA')
    expect((await remote.state(a.threadId)).opening).not.toBeNull()
    await vi.waitFor(async () => expect((await remote.state(a.threadId)).session?.udid).toBe('AAA'))
    const st = await remote.state(b.threadId)
    expect(st.devices.find((d) => d.udid === 'AAA')?.blocked).toBe('in-use')
    expect(JSON.stringify(st)).not.toContain('Bauen')
  })
  it('shows a device from elsewhere only as the run the thread has opened on the Mac', async () => {
    await sim.attach(a, 'FFF')
    expect((await watch()).status).toBe(0)
    expect(preview).not.toBeNull()
    const { path } = await remote.ticket(a.threadId, 'phone')
    restartElsewhere('FFF')
    await expect(remote.alive(a.threadId, 'phone')).rejects.toThrow('außerhalb')
    expect(await remote.alive(a.threadId, 'phone')).toBe(false)
    const { out, res } = sink()
    await remote.stream(path, 'phone', res)
    expect(out.status).toBe(410)
    await expect(remote.ticket(a.threadId, 'phone')).rejects.toThrow('außerhalb')
    await expect(remote.photo(a.threadId)).rejects.toThrow('außerhalb')
    remote.open(a.threadId, 'FFF')
    await vi.waitFor(async () => expect((await remote.state(a.threadId)).error).toContain('außerhalb'))
  })
  it('refuses a device that was started elsewhere in the very moment of the start', async () => {
    const boot = vi.spyOn(fake, 'boot').mockImplementationOnce(async (u) => (set(u, 'booted'), false))
    remote.open(a.threadId, 'AAA')
    await vi.waitFor(async () => expect((await remote.state(a.threadId)).error).toContain('gestartet'))
    boot.mockRestore()
    expect(sim.session(a.threadId)).toBeNull()
    // Opened on the Mac afterwards: the old message is gone
    await sim.attach(a, 'AAA')
    expect((await remote.state(a.threadId)).error).toBeNull()
    // Not the title of the other thread
    remote.open(b.threadId, 'AAA')
    await vi.waitFor(async () => expect((await remote.state(b.threadId)).error).toContain('anderen Thread'))
  })
  it('does not bind a device whose start was cancelled by closing', async () => {
    remote.open(a.threadId, 'AAA')
    await remote.close(a.threadId)
    await vi.waitFor(async () => expect((await remote.state(a.threadId)).opening).toBeNull())
    expect(sim.session(a.threadId)).toBeNull()
  })
  it('says what is missing on a Mac without Xcode or Baguette and offers no device', async () => {
    const all = await fake.setup()
    const setup = vi.spyOn(fake, 'setup')
    for (const [part, missing] of [['xcode', 'xcode'], ['runtime', 'runtime'], ['helper', 'helper']] as const) {
      setup.mockResolvedValue({ ...all, ios: { ...all.ios, [part]: false } })
      expect(await remote.state(a.threadId)).toMatchObject({ available: true, missing, devices: [], session: null })
    }
    setup.mockResolvedValue({ ...all, ios: { ...all.ios, supported: false } })
    expect((await remote.state(a.threadId)).available).toBe(false)
    setup.mockRestore()
  })
  it('uses an address once, only for the phone that asked, and leaves pictures out when the phone is slow', async () => {
    await sim.attach(a, 'AAA')
    const { path } = await remote.ticket(a.threadId, 'phone')
    expect(path.startsWith(SIM_STREAM_PREFIX)).toBe(true)
    const other = sink()
    await remote.stream(path, 'other', other.res)
    expect(other.out.status).toBe(403)
    const s = sink()
    await remote.stream(path, 'phone', s.res)
    preview!.image(Buffer.from('one'))
    s.out.writableLength = 1e6
    preview!.image(Buffer.from('two'))
    preview!.image(Buffer.from('three'))
    s.out.writableLength = 0
    s.out.fire('drain')
    expect(s.out.status).toBe(200)
    expect(s.out.body.match(/one|two|three/g)).toEqual(['one', 'three'])
    const again = sink()
    await remote.stream(path, 'phone', again.res)
    expect(again.out.status).toBe(403)
  })
  it('ends the picture without a sign of life, when remote control is turned off and when the device is released', async () => {
    await sim.attach(a, 'AAA')
    vi.useFakeTimers()
    remote.shutdown()
    remote = createSimulatorRemote({ enabled: () => enabled })
    const show = async () => {
      const out = await watch()
      preview!.image(Buffer.from('x'))
      return out
    }
    let out = await show()
    vi.advanceTimersByTime(ALIVE_MS - 2000)
    expect(await remote.alive(a.threadId, 'phone')).toBe(true)
    vi.advanceTimersByTime(ALIVE_MS - 2000)
    expect(out.destroyed).toBe(false)
    vi.advanceTimersByTime(4000)
    expect(out.destroyed).toBe(true)
    expect(calls).toContain('preview stop')
    expect(await remote.alive(a.threadId, 'phone')).toBe(false)
    out = await show()
    enabled = false
    vi.advanceTimersByTime(1500)
    expect(out.destroyed).toBe(true)
    enabled = true
    out = await show()
    await sim.detach(a.threadId)
    expect(out.destroyed).toBe(true)
  })
  it('takes input only while watching, stays on the screen and lifts a lost finger', async () => {
    await sim.attach(a, 'AAA')
    await expect(remote.input(a.threadId, 'phone', [{ type: 'down', x: 1, y: 1 }])).rejects.toThrow('beendet')
    await expect(remote.text(a.threadId, 'phone', 'hi')).rejects.toThrow('beendet')
    vi.useFakeTimers()
    remote.shutdown()
    remote = createSimulatorRemote({ enabled: () => enabled })
    await watch()
    calls.length = 0
    // The movement of a gesture whose beginning was lost does nothing
    await remote.input(a.threadId, 'phone', [{ type: 'move', x: 5, y: 5 }, { type: 'down', x: 50, y: 60 }, { type: 'move', x: 9999, y: -4 }])
    expect(calls).toEqual(['input down 50,60', 'input move 401.5,0.5'])
    vi.advanceTimersByTime(FINGER_MS + 1500)
    expect(calls.at(-1)).toBe('input up 401.5,0.5')
    calls.length = 0
    await remote.input(a.threadId, 'phone', [{ type: 'down', x: 1, y: 1 }, { type: 'down', x: 9, y: 9 }, { type: 'up', x: 9, y: 9 }])
    expect(calls).toEqual(['input down 1,1', 'input up 1,1', 'input down 9,9', 'input up 9,9'])
    await expect(remote.input(b.threadId, 'phone', [{ type: 'button', name: 'home' }])).rejects.toThrow('beendet')
  })
})
