import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DictationEvent } from '../src/shared/api/dictation'
import type { DecisionOption } from '../src/shared/types'
import { BuddyService, MIN_CARD_MS, type BuddyDeps, type SidebarLook } from '../src/main/buddy/service'
import type { ToDevice } from '../src/main/buddy/protocol'
import { emitUi, internal } from '../src/main/bus'
import { getRepo, initContext } from '../src/main/context'
import { coordinatorToolDefs } from '../src/main/coordinator/tools'
import { beginTurnOrigin, endTurnOrigin, queueTurnOrigin, VIA_BUDDY } from '../src/main/coordinator/turn-origin'
import { postMessage } from '../src/main/coordinator/chat'
import { setSecretCipher } from '../src/main/hub/connectors'
import { permissionCardOptions } from '../src/main/mcp/tools'
import { answerDecision, createDecision, waitForDecision } from '../src/main/services/decisions'
import { FakeBuddy } from './buddy-device'

const SERIAL = 'A0:B1:C2:D3:E4:F5'
type Card = Extract<ToDevice, { t: 'card' }>

let projectId: string
let service: BuddyService
let device: FakeBuddy
let opened: string[]
let ports: { path: string; serial: string }[]
let locked: boolean
let look: SidebarLook
let imagesRead: string[]
let sent: [string, string][]
let voice: { source: string; emit: (e: DictationEvent) => void; pcm: Buffer[]; stopped: boolean; killed: boolean } | null

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  initContext({ dataDir: mkdtempSync(join(tmpdir(), 'buddy-')), deviceName: 'Test' })
  setSecretCipher({ encrypt: (s: string) => `enc:${s}`, decrypt: (s: string) => s.slice(4) } as never)
  projectId = getRepo().createProject({ name: 'Demo', path: '/tmp/demo' }).id
  device = new FakeBuddy()
  opened = []
  ports = [{ path: '/dev/cu.usbmodem101', serial: SERIAL }]
  locked = false
  look = { order: [], tasked: [], symbols: {}, images: {} }
  imagesRead = []
  sent = []
  voice = null
  const deps: BuddyDeps = {
    supported: true,
    listPorts: async () => ports,
    openPort: (path, on) => {
      opened.push(path)
      device.write = on.data
      return { write: (l) => device.receive(l), close: on.close }
    },
    locked: () => locked,
    hostName: () => 'Testrechner',
    network: async () => ({ host: 'Testrechner', ips: ['192.168.0.2'] }),
    sidebar: () => look,
    projectImage: (id, edge) => (imagesRead.push(id), { width: edge, height: edge, data: Buffer.alloc(edge * edge * 4, 255) }),
    startVoice: (source, emit) => {
      const v = (voice = { source, emit, pcm: [] as Buffer[], stopped: false as boolean, killed: false as boolean })
      return { push: (b) => void v.pcm.push(b), stop: () => void (v.stopped = true), kill: () => void (v.killed = true) }
    },
    sendToCoordinator: (p, text) => void sent.push([p, text])
  }
  service = new BuddyService(deps)
})
afterEach(() => {
  service.stop()
  setSecretCipher(null)
  vi.useRealTimers()
})

const settle = async (ms = 0): Promise<void> => void (await vi.advanceTimersByTimeAsync(ms))
async function connect(keep = false): Promise<void> {
  service.setEnabled(true)
  await settle()
  await service.pair(SERIAL)
  service.enterCode(device.code)
  expect(service.status().link).toBe('connected')
  if (!keep) device.got = []
}
const last = <T extends ToDevice['t']>(kind: T): Extract<ToDevice, { t: T }> | undefined => device.got.filter((m) => m.t === kind).at(-1) as never
const card = (): Card => last('card')!

const YES_NO: DecisionOption[] = [
  { id: 'o1', label: 'Ja' },
  { id: 'o2', label: 'Nein' }
]
/** Open card with a run waiting for it. */
async function ask(input: Partial<Parameters<typeof createDecision>[0]> = {}): Promise<string> {
  const d = createDecision({ projectId, question: 'Soll ich das Menü links zeigen?', options: YES_NO, ...input })
  void waitForDecision(d.id)
  await settle(200)
  return d.id
}
const permission = (toolName: string, input: Record<string, unknown>, meta: Record<string, unknown> = {}): Partial<Parameters<typeof createDecision>[0]> => ({
  kind: 'permission',
  question: 'Befehl ausführen?',
  options: permissionCardOptions({ verdict: 'ask', reason: '', canRemember: true, remember: { kind: 'command', value: 'npm test' } } as never),
  meta: { toolName, input, card: { title: 'Befehl ausführen', target: input.command ?? input.file_path ?? input.url }, ...meta }
})
const status = (id: string): string => getRepo().getDecision(id)!.status

describe('Off and pairing', () => {
  it('is off by default and opens no port', async () => {
    service.start()
    await settle(20_000)
    expect(service.status()).toMatchObject({ enabled: false, link: 'off' })
    expect(opened).toEqual([])
  })

  it('switched on but not paired: lists devices, opens none by itself', async () => {
    service.setEnabled(true)
    await settle(20_000)
    expect(service.status().candidates).toEqual([SERIAL])
    expect(opened).toEqual([])
  })

  it('stores the key encrypted and reconnects by itself after a restart', async () => {
    await connect()
    const stored = getRepo().getSetting<{ key: string }>('buddy.paired', null as never)
    expect(stored.key).toBe(`enc:${device.key}`)
    service.stop()
    opened = []
    service.start()
    await settle(6000)
    expect(service.status().link).toBe('connected')
  })

  it('does not even open another device once one is paired', async () => {
    await connect()
    service.stop()
    ports = [{ path: '/dev/cu.usbmodem999', serial: '00:00:00:00:00:02' }]
    opened = []
    service.start()
    await settle(20_000)
    expect(opened).toEqual([])
    expect(service.status().link).toBe('none')
  })

  it('a device with the same serial but without the key gets nothing', async () => {
    await connect()
    service.stop()
    device = new FakeBuddy()
    service.start()
    const id = await ask()
    await settle(6000)
    expect(service.status().link).toBe('forgotten')
    expect(device.got).toEqual([])
    expect(status(id)).toBe('open')
  })

  it('a code that has run out is not followed by a new one without a click', async () => {
    service.setEnabled(true)
    await settle()
    await service.pair(SERIAL)
    expect(service.status().link).toBe('code')
    await settle(130_000)
    expect(service.status().link).toBe('none')
    device.raw = []
    await settle(130_000)
    expect(device.raw).toEqual([])
    await service.pair(SERIAL)
    expect(service.status().link).toBe('code')
  })

  it('choosing another device leaves the first one', async () => {
    const OTHER = '00:00:00:00:00:02'
    ports.push({ path: '/dev/cu.usbmodem202', serial: OTHER })
    service.setEnabled(true)
    await settle()
    device.mute = true
    await service.pair(OTHER)
    expect(service.status().link).toBe('waiting')
    device.mute = false
    await service.pair(SERIAL)
    expect(opened).toEqual(['/dev/cu.usbmodem202', '/dev/cu.usbmodem101'])
    expect(service.status().link).toBe('code')
  })

  it('a stored key that cannot be read stops the connection, not the app', async () => {
    await connect()
    service.stop()
    setSecretCipher({ encrypt: (s: string) => s, decrypt: () => { throw new Error('other keychain') } } as never)
    service.start()
    await settle(6000)
    expect(service.status().link).toBe('nokey')
    expect(device.got).toEqual([])
  })

  it('refuses to pair if the key cannot be stored safely', async () => {
    service.setEnabled(true)
    setSecretCipher({ encrypt: () => { throw new Error('no keychain') }, decrypt: (s: string) => s } as never)
    await expect(service.pair(SERIAL)).rejects.toThrow('no keychain')
    expect(opened).toEqual([])
  })

  it('removing deletes the key on both sides, switching off closes the port', async () => {
    await connect()
    service.unpair()
    expect(getRepo().getSetting('buddy.paired', null)).toBeNull()
    expect(device.key).toBeNull()
    await settle(300)
    expect(service.status()).toMatchObject({ paired: null, link: 'none' })
    service.setEnabled(false)
    expect(service.status().link).toBe('off')
  })
})

describe('What the display gets', () => {
  it('titles without paths and without internal IDs', async () => {
    const th = getRepo().createThread({ projectId, title: 'Lies /Users/x/geheim.txt', harness: 'claude-code' })
    getRepo().updateThread(th.id, { status: 'running' })
    await connect()
    await ask()
    service.push()
    await settle(200)
    const all = JSON.stringify(device.got)
    expect(last('state')).toMatchObject({ run: 1, threads: [{ m: 'wait', t: 'Demo' }, { m: 'run', t: 'Lies […]' }] })
    for (const secret of [projectId, th.id, '/Users', '/tmp/demo']) expect(all).not.toContain(secret)
  })

  it('with the Mac locked nothing readable and no answers', async () => {
    await connect()
    const id = await ask()
    const c = card()
    locked = true
    service.push()
    expect(last('state')).toMatchObject({ threads: [], run: 0, wait: 0 })
    expect(device.got.at(-1)).toMatchObject({ t: 'state' })
    expect(last('nocard')).toBeTruthy()
    await settle(MIN_CARD_MS)
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(status(id)).toBe('open')
  })
})

describe('Project icons', () => {
  const projects = () => last('projects')!.list
  const icons = () => device.got.filter((m) => m.t === 'icon')

  it('firmware without icons gets the plain list as before', async () => {
    look.images = { [projectId]: 'v1' }
    await connect(true)
    await settle(6000)
    expect(projects()).toEqual([{ k: expect.any(String), n: 'Demo' }])
    device.say({ t: 'icon', i: '0123456789abcdef' })
    expect(icons()).toEqual([])
  })

  it('sends an icon only on request and only one from the list', async () => {
    device = new FakeBuddy({ icons: 32 })
    look.images = { [projectId]: 'v1' }
    await connect(true)
    await settle(6000)
    const name = projects()[0].i!
    expect(icons()).toEqual([])
    expect(imagesRead).toEqual([])
    device.say({ t: 'icon', i: '0123456789abcdef' })
    expect(icons()).toEqual([])
    device.say({ t: 'icon', i: name })
    expect(icons()).toEqual([{ t: 'icon', i: name, d: expect.any(String) }])
    expect(Buffer.from(icons()[0].d as string, 'base64')).toHaveLength(32 * 32 * 2)
    // A device that asks on and on does not keep the Mac busy
    for (let i = 0; i < 10; i++) device.say({ t: 'icon', i: name })
    expect(icons()).toHaveLength(3)
  })

  it('a changed logo gets a new name, everything else keeps its own', async () => {
    device = new FakeBuddy({ icons: 32 })
    const other = getRepo().createProject({ name: 'Zwei', path: '/tmp/zwei' }).id
    look = { ...look, symbols: { [other]: 'leaf' }, images: { [projectId]: 'v1' } }
    await connect(true)
    await settle(6000)
    const before = Object.fromEntries(projects().map((p) => [p.n, p.i]))
    look = { ...look, images: { [projectId]: 'v2' } }
    emitUi({ type: 'sidebar.updated' } as never)
    await settle(6000)
    const after = Object.fromEntries(projects().map((p) => [p.n, p.i]))
    expect(after.Zwei).toBe(before.Zwei)
    expect(after.Demo).not.toBe(before.Demo)
  })

  it('a logo changed while the buddy was switched off is there afterwards', async () => {
    device = new FakeBuddy({ icons: 32 })
    look.images = { [projectId]: 'v1' }
    await connect(true)
    await settle(6000)
    const before = projects()[0].i
    service.setEnabled(false)
    look = { ...look, images: { [projectId]: 'v2' } }
    device.got = []
    service.setEnabled(true)
    await settle(12_000)
    expect(projects()[0].i).not.toBe(before)
  })

  it('with the Mac locked there are no icons', async () => {
    device = new FakeBuddy({ icons: 32 })
    look.images = { [projectId]: 'v1' }
    await connect(true)
    await settle(6000)
    const name = projects()[0].i!
    locked = true
    device.say({ t: 'icon', i: name })
    expect(icons()).toEqual([])
  })

  it('lists projects in the order of the sidebar: with a task, pinned in their own order, then the rest', async () => {
    const add = (name: string, pinned = false): string => {
      const { id } = getRepo().createProject({ name, path: `/tmp/${name}` })
      if (pinned) getRepo().updateProject(id, { pinned: true })
      return id
    }
    const [a, b, task] = [add('A', true), add('B', true), add('Aufgabe')]
    // The window's order can contain projects of other computers pinned here; they are not offered on the display
    look = { ...look, order: [b, 'prj_other_mac', a], tasked: [task] }
    await connect(true)
    await settle(6000)
    expect(projects().map((p) => p.n)).toEqual(['Aufgabe', 'B', 'A', 'Demo'])
  })
})

describe('Answering cards', () => {
  it('answers a plain question once, with the option that was tapped', async () => {
    await connect()
    const id = await ask()
    const c = card()
    expect(c).toMatchObject({ ro: false, title: 'Soll ich das Menü links zeigen?', opts: [{ l: 'Ja' }, { l: 'Nein' }] })
    await settle(MIN_CARD_MS)
    device.say({ t: 'answer', k: c.k, o: c.opts[1].k })
    expect(getRepo().getDecision(id)).toMatchObject({ status: 'answered', answer: 'o2' })
    expect(last('result')).toMatchObject({ ok: true })
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(last('result')).toMatchObject({ ok: false })
    expect(getRepo().getDecision(id)!.answer).toBe('o2')
  })

  it('allows a harmless command only once, never permanently', async () => {
    await connect()
    const id = await ask(permission('Bash', { command: 'npm test' }))
    const c = card()
    expect(getRepo().getDecision(id)!.options.length).toBe(4)
    expect(c.ro).toBe(false)
    expect(c.text).toContain('npm test')
    expect(c.opts).toHaveLength(2)
    await settle(MIN_CARD_MS)
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    const d = getRepo().getDecision(id)!
    expect(d.answer).toBe(d.options[0].id)
  })

  it.each([
    'git push',
    'git push origin main',
    'npm test && git push',
    'git send-pack origin',
    'git reset --hard HEAD~3',
    'git diff --output=x',
    'git -c core.pager=x log',
    'sudo ls',
    'npm run deploy',
    'npm publish',
    'npm install left-pad',
    'npm test; rm -rf .',
    'npm test | sh',
    'npm test\nrm -rf .',
    'npm test $(cat .env)',
    'terraform apply',
    'curl -X POST https://api.stripe.com/v1/charges',
    'cat .env',
    'cat ~/.ssh/id_rsa',
    'rm -rf build',
    'ls /Users/x/secret',
    'bash -c ls',
    'NODE_OPTIONS=x npm test',
    'pytest --basetemp=src',
    'tsc --outdir src',
    'npm test --prefix ../x'
  ])('shows "%s" only and refuses the answer', async (command) => {
    await connect()
    const id = await ask(permission('Bash', { command }))
    const c = card()
    expect(c).toMatchObject({ ro: true, opts: [] })
    expect(JSON.stringify(c)).not.toContain(command)
    await settle(MIN_CARD_MS)
    for (const o of ['o1', 'allow_always', 'x']) device.say({ t: 'answer', k: c.k, o })
    expect(status(id)).toBe('open')
  })

  it.each([
    ['Write', { file_path: 'a.ts', content: 'x' }, {}],
    ['WebFetch', { url: 'https://example.com' }, {}],
    ['mcp__gmail__send_message', { to: 'a' }, {}],
    ['Bash', { command: 'npm test', dangerouslyDisableSandbox: true }, {}],
    ['Bash', { command: 'npm test' }, { sensitive: true }],
    ['Bash', { command: 'npm test' }, { card: { title: 'Befehl ausführen', target: 'npm run lint' } }],
    ['Unbekannt', {}, {}]
  ])('permission for %s %j only on the Mac', async (tool, input, meta) => {
    await connect()
    await ask(permission(tool, input, meta))
    expect(card()).toMatchObject({ ro: true, opts: [] })
  })

  it.each([
    [{ kind: 'harness_switch' as const }],
    [{ question: 'Soll ich auf main pushen?' }],
    [{ question: 'Das kostet 20 € im Monat. Weiter?' }],
    [{ question: 'Wie weiter?', options: [{ id: 'o1', label: 'API-Schlüssel anlegen' }, { id: 'o2', label: 'Nein' }] }],
    [{ options: [{ id: 'o1', label: 'Ja', description: 'mit Nebenwirkung' }, { id: 'o2', label: 'Nein' }] }],
    [{ options: [] }],
    [{ question: 'x'.repeat(500) }],
    [{ question: 'Lies /etc/passwd?' }],
    [{ recommendation: 'Direkt veröffentlichen' }],
    [{ question: 'Soll ich die Änderungen auf GitHub hochladen?' }],
    [{ question: 'Pushe ich das jetzt?' }],
    [{ question: 'Nach origin/main übertragen?' }],
    [{ question: 'Soll ich die Domain bestellen?' }],
    [{ question: 'Upgrade auf den Pro-Tarif?' }],
    [{ question: 'Hotel jetzt buchen?' }],
    [{ question: 'Soll ich API_KEY eintragen?' }],
    [{ question: 'Datenbank leeren?' }],
    [{ question: 'Kreditkarte hinterlegen?' }],
    [{ question: 'Für diese Sitzung erlauben?' }],
    [{ question: 'Schreibzugriff freigeben?' }],
    [{ question: "Don't ask again?" }]
  ])('question %j only on the Mac', async (input) => {
    await connect()
    await ask(input)
    expect(card()).toMatchObject({ ro: true, opts: [] })
  })
})

describe('Stale cards', () => {
  it('answered on the Mac in the meantime: the tap changes nothing', async () => {
    await connect()
    const id = await ask()
    const c = card()
    await settle(MIN_CARD_MS)
    answerDecision(id, 'o1')
    device.say({ t: 'answer', k: c.k, o: c.opts[1].k })
    expect(getRepo().getDecision(id)!.answer).toBe('o1')
    expect(last('result')).toMatchObject({ ok: false })
  })

  it('changed in the meantime: the tap for the old version does not count', async () => {
    await connect()
    const id = await ask()
    const c = card()
    await settle(MIN_CARD_MS)
    getRepo().db.prepare('UPDATE decisions SET question = ? WHERE id = ?').run('Soll ich etwas ganz anderes tun?', id)
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(status(id)).toBe('open')
    expect(card().k).not.toBe(c.k)
  })

  it('left over from an earlier start, nobody waiting: not shown', async () => {
    await connect()
    createDecision({ projectId, question: 'Alt?', options: YES_NO })
    await settle(200)
    expect(last('card')).toBeUndefined()
  })

  it('a tap right after the card appeared does not count', async () => {
    await connect()
    const id = await ask()
    const c = card()
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(status(id)).toBe('open')
  })

  it('a new card does not replace the one on the display, and "later" moves on', async () => {
    await connect()
    await ask({ question: 'Erste?' })
    const first = card()
    await ask({ question: 'Zweite?' })
    expect(card()).toMatchObject({ k: first.k, more: 1 })
    device.say({ t: 'later', k: first.k })
    expect(card().title).toBe('Zweite?')
  })

  it('put off with "later" it comes back on request', async () => {
    await connect()
    const id = await ask()
    device.say({ t: 'later', k: card().k })
    expect(device.got.at(-2)?.t === 'nocard' || device.got.at(-1)?.t === 'nocard').toBe(true)
    const before = device.got.filter((m) => m.t === 'card').length
    device.say({ t: 'cards' })
    expect(device.got.filter((m) => m.t === 'card')).toHaveLength(before + 1)
    await settle(MIN_CARD_MS)
    device.say({ t: 'answer', k: card().k, o: card().opts[0].k })
    expect(getRepo().getDecision(id)!.answer).toBe('o1')
    device.say({ t: 'cards' })
    expect(last('result')).toMatchObject({ ok: false })
  })

  it('a question of the coordinator, without a thread, still counts as waiting after "later"', async () => {
    await connect()
    await ask()
    device.say({ t: 'later', k: card().k })
    await settle(200)
    expect(last('nocard')).toBeTruthy()
    expect(last('state')).toMatchObject({ wait: 1, threads: [{ m: 'wait', t: 'Demo' }] })
  })

  it('the run gave up waiting: the card is gone and the tap changes nothing', async () => {
    await connect()
    const d = createDecision({ projectId, question: 'Links oder rechts?', options: YES_NO })
    const stop = new AbortController()
    const answer = waitForDecision(d.id, stop.signal).catch(() => 'aborted')
    await settle(200 + MIN_CARD_MS)
    const c = card()
    stop.abort()
    expect(await answer).toBe('aborted')
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(status(d.id)).toBe('open')
    expect(last('nocard')).toBeTruthy()
  })

  it('handles of an earlier connection are void', async () => {
    await connect()
    const id = await ask()
    const c = card()
    await settle(MIN_CARD_MS)
    device.write('{"t":"boot"}\n')
    await settle(MIN_CARD_MS)
    device.say({ t: 'answer', k: c.k, o: c.opts[0].k })
    expect(status(id)).toBe('open')
  })
})

describe('Speaking', () => {
  const project = (): string => last('projects')!.list[0].k
  const speak = (text: string): void => {
    device.say({ t: 'talk', p: project() })
    device.say({ t: 'audio', d: Buffer.alloc(640).toString('base64') })
    device.say({ t: 'talk_end' })
    voice!.emit({ kind: 'final', text } as DictationEvent)
  }
  beforeEach(async () => {
    await connect()
    device.got = []
    service['last'].clear()
    service.push()
  })

  it('sends nothing before the confirmation, then exactly the text shown, once', () => {
    speak('Bau einen Kalender')
    expect(voice).toMatchObject({ source: 'device', stopped: true })
    expect(voice!.pcm).toHaveLength(1)
    const v = last('voice')!
    expect(v).toMatchObject({ phase: 'confirm', text: 'Bau einen Kalender', n: 'Demo' })
    expect(sent).toEqual([])
    device.say({ t: 'talk_send', k: 'falsch' })
    expect(sent).toEqual([])
  })

  it('sends after the confirmation', () => {
    speak('Bau einen Kalender')
    const k = last('voice')!.k!
    device.say({ t: 'talk_send', k })
    device.say({ t: 'talk_send', k })
    expect(sent).toEqual([[projectId, 'Bau einen Kalender']])
  })

  it('cancelled or left lying: nothing is sent', async () => {
    speak('Bau einen Kalender')
    const k = last('voice')!.k!
    await settle(121_000)
    device.say({ t: 'talk_send', k })
    expect(sent).toEqual([])
    speak('Noch einmal')
    device.say({ t: 'talk_cancel' })
    device.say({ t: 'talk_send', k: last('voice')!.k ?? 'x' })
    expect(sent).toEqual([])
  })

  it('locking the Mac ends a recording and takes a spoken text off the display', () => {
    speak('Bau einen Kalender')
    const k = last('voice')!.k!
    locked = true
    service.push()
    expect(last('voice')).toEqual({ t: 'voice', phase: 'idle' })
    locked = false
    service.push()
    device.say({ t: 'talk_send', k })
    expect(sent).toEqual([])
    device.say({ t: 'talk', p: project() })
    locked = true
    service.push()
    expect(voice!.killed).toBe(true)
    expect(last('voice')).toEqual({ t: 'voice', phase: 'idle' })
  })

  it('refuses unknown projects, a locked Mac and endless audio', () => {
    device.say({ t: 'talk', p: 'fremd' })
    expect(voice).toBeNull()
    locked = true
    device.say({ t: 'talk', p: project() })
    expect(voice).toBeNull()
    locked = false
    device.say({ t: 'talk', p: project() })
    const chunk = Buffer.alloc(3000).toString('base64')
    for (let i = 0; i < 600; i++) device.say({ t: 'audio', d: chunk })
    expect(voice!.stopped).toBe(true)
    expect(voice!.pcm.length).toBeLessThanOrEqual(480)
  })

  it('without a microphone on the device the one of the Mac records', async () => {
    service.unpair()
    await settle(300)
    device = new FakeBuddy({ mic: false })
    await service.pair(SERIAL)
    service.enterCode(device.code)
    device.say({ t: 'talk', p: project() })
    expect(voice!.source).toBe('mac')
  })

  it('a spoken message can neither apply nor discard work', async () => {
    const th = getRepo().createThread({ projectId, title: 'X', harness: 'claude-code' })
    getRepo().updateThread(th.id, { status: 'review' })
    const merge = coordinatorToolDefs(projectId, () => undefined).filter((d) => /merge|discard/.test(d.name))
    expect(merge.length).toBeGreaterThan(0)
    const m = postMessage({ projectId, role: 'user', content: 'Übernimm das', meta: { via: VIA_BUDDY } })
    queueTurnOrigin(projectId, m.id)
    beginTurnOrigin(projectId)
    for (const d of merge) {
      const r = (await d.handler({ thread_id: th.id } as never, {})) as { isError?: boolean; content: { text: string }[] }
      expect(r.isError).toBe(true)
      expect(r.content[0].text).toContain('desk buddy')
    }
    endTurnOrigin(projectId)
  })
})

describe('Settings, tones and battery', () => {
  const SETTINGS = { vol: 40, mute: false, tq: true, td: false, te: true, quiet: true, qf: 44, qt: 16, bright: 85, off: 10, cable: true, wifi: false, lang: 'mac' }
  const events = () => device.got.filter((m) => m.t === 'event').map((m) => m.e)

  it('shows what the device reports and sends checked changes only to a device that knows settings', async () => {
    await connect(true)
    expect(last('host')).toEqual({ t: 'host', n: 'Testrechner' })
    service.changeSettings({ vol: 10 })
    service.testTone()
    expect(last('set')).toBeUndefined()
    expect(last('beep')).toBeUndefined()
    device.say({ t: 'settings', ...SETTINGS })
    device.say({ t: 'power', usb: true, bat: true, mv: 4120 })
    expect(service.status()).toMatchObject({ settings: SETTINGS, power: { usb: true, battery: true, millivolts: 4120, percent: null } })
    service.changeSettings({ vol: 10, bright: 500, off: 7, key: 'x', mute: 'yes' })
    expect(last('set')).toEqual({ t: 'set', vol: 10 })
    device.got = []
    for (const bad of [null, 'vol', {}, { vol: -1 }]) service.changeSettings(bad)
    expect(device.got).toEqual([])
    service.testTone()
    expect(last('beep')).toBeDefined()
  })

  it('drops incomplete or wrong settings from the device', async () => {
    await connect()
    device.say({ t: 'settings', ...SETTINGS, vol: 101 })
    device.say({ t: 'settings', vol: 10 })
    expect(service.status().settings).toBeNull()
  })

  it('forgets settings and level with the connection', async () => {
    await connect()
    device.say({ t: 'settings', ...SETTINGS })
    device.say({ t: 'power', usb: true, bat: false })
    service.setEnabled(false)
    expect(service.status()).toMatchObject({ settings: null, power: null })
  })

  it('announces a question once: not again after "later" or a new connection, and no old ones', async () => {
    await connect()
    await ask()
    expect(events()).toEqual(['question'])
    expect(device.got.findIndex((m) => m.t === 'state')).toBeLessThan(device.got.findIndex((m) => m.t === 'event'))
    device.say({ t: 'later', k: card().k })
    device.say({ t: 'cards' })
    await settle(200)
    service.setEnabled(false)
    service.setEnabled(true)
    await settle(200)
    expect(service.status().link).toBe('connected')
    expect(events()).toEqual(['question'])
    service.setEnabled(false)
    await ask({ question: 'Zweite Frage?' })
    await settle(61_000)
    service.setEnabled(true)
    await settle(200)
    expect(events()).toEqual(['question'])
  })

  it('announces finished and failed threads, nothing while the Mac is locked', async () => {
    await connect()
    for (const status of ['done', 'failed', 'stopped']) internal.emit('thread.finished', { status })
    expect(events()).toEqual(['done', 'fail'])
    locked = true
    service.push()
    expect(last('host')).toEqual({ t: 'host', n: '' })
    internal.emit('thread.finished', { status: 'failed' })
    await ask()
    expect(events()).toEqual(['done', 'fail'])
  })

  it('a reset on the display ends the pairing; an unproven claim of it deletes nothing', async () => {
    await connect()
    const key = device.key
    device.key = null
    device.write(JSON.stringify({ t: 'boot' }) + '\n')
    expect(service.status()).toMatchObject({ link: 'forgotten', paired: { id: device.id } })
    device.key = key
    device.write(JSON.stringify({ t: 'boot' }) + '\n')
    expect(service.status().link).toBe('connected')
    device.say({ t: 'forget' })
    await settle(300)
    expect(service.status().paired).toBeNull()
  })
})
