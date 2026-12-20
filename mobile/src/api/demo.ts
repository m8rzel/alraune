// Demo-Weg: glaubwürdige Beispieldaten aus dem Screen-Design, damit die App ohne Mac vorführbar ist.
// Verhält sich wie ein Mac: Aufrufe ändern den Zustand, Live-Events laufen über poll() (inkl. message.delta).
import type {
  Artifact,
  ChecklistItem,
  Decision,
  Device,
  EventsResponse,
  HarnessInfo,
  Hello,
  Message,
  Project,
  RemoteChannel,
  RemoteEvent,
  RemoteStatus,
  StartThreadInput,
  Thread,
  ArtifactComment,
  ConnectorSummary,
  HarnessQuota,
  PluginView,
  RoutingRule,
  SkillView,
} from './contract'
import { INBOX_NAME, INBOX_PROJECT_ID } from './contract'
import { RemoteCallError, type Args, type PollOptions, type Result, type Transport } from './transport'

export const DEMO_MACS = [
  { id: 'demo-mac-mini', name: 'Mac mini', address: '100.84.12.7' },
  { id: 'demo-macbook-pro', name: 'MacBook Pro', address: '100.84.12.3' },
] as const

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
let idCounter = 0
const newId = (p: string) => `${p}-${Date.now().toString(36)}-${(idCounter++).toString(36)}`

interface World {
  status: Omit<RemoteStatus, 'activeThreads' | 'runningThreads'>
  projects: Project[]
  threads: Thread[]
  messages: Message[]
  checklist: ChecklistItem[]
  decisions: Decision[]
  artifacts: Artifact[]
  /** Text, der im laufenden Thread Stück für Stück „live“ ankommt. */
  live: { threadId: string; messageId: string; chunks: string[] } | null
}

const thread = (t: Partial<Thread> & Pick<Thread, 'id' | 'projectId' | 'title' | 'status' | 'harness'>): Thread => ({
  model: null,
  effort: null,
  branch: null,
  stepText: null,
  unread: false,
  createdAt: ago(60),
  updatedAt: ago(5),
  ...t,
})

const msg = (m: Partial<Message> & Pick<Message, 'id' | 'projectId' | 'role' | 'content'>): Message => ({
  threadId: null,
  kind: 'text',
  meta: {},
  createdAt: ago(10),
  ...m,
})

function macMiniWorld(): World {
  const P = 'p-alraune'
  const S = 'p-spacelane'
  return {
    status: { deviceName: 'Mac mini', appVersion: '0.9.2', platform: 'macOS 27', cpuPercent: 34, memUsedGb: 18, memTotalGb: 32 },
    projects: [
      { id: P, name: 'alraune', color: '#3e63ff', pinned: true, archived: false, lockedByDevice: null, updatedAt: ago(4) },
      { id: S, name: 'spacelane.io', color: '#2fbf71', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(60 * 26) },
    ],
    threads: [
      thread({ id: 't-mobile', projectId: P, title: 'Mobile-Version entwerfen', status: 'running', harness: 'claude-code', model: 'opus', effort: 'high', branch: 'claude/mobile', stepText: 'liest DevicesSettings.tsx', createdAt: ago(12), updatedAt: ago(1) }),
      thread({ id: 't-share', projectId: P, title: 'Teilen-Dialog überarbeitet', status: 'review', harness: 'claude-code', model: 'sonnet', effort: 'medium', branch: 'claude/teilen', stepText: '+184 −62 · 7 Dateien', unread: true, createdAt: ago(80), updatedAt: ago(20) }),
      thread({ id: 't-onboard', projectId: P, title: 'Erst-Start-Check prüft Harnesses', status: 'done', harness: 'codex', model: 'gpt-5.5', effort: 'medium', createdAt: ago(60 * 5), updatedAt: ago(60 * 4) }),
      thread({ id: 't-art', projectId: P, title: 'Artefakte je Dokumenttyp', status: 'done', harness: 'claude-code', model: 'opus', createdAt: ago(60 * 30), updatedAt: ago(60 * 28) }),
      thread({ id: 't-coord', projectId: P, title: 'Koordinator ohne Thread-Kennungen', status: 'done', harness: 'gemini', createdAt: ago(60 * 50), updatedAt: ago(60 * 49) }),
      thread({ id: 't-landing', projectId: S, title: 'Landingpage: Preise aktualisieren', status: 'done', harness: 'claude-code', model: 'sonnet', createdAt: ago(60 * 27), updatedAt: ago(60 * 26) }),
      thread({ id: 't-blog', projectId: S, title: 'Blogartikel Tailscale', status: 'stopped', harness: 'opencode', createdAt: ago(60 * 28), updatedAt: ago(60 * 27) }),
    ],
    messages: [
      msg({ id: 'm1', projectId: P, role: 'user', content: 'Kannst du parallel eine Mobile-Version entwerfen? Ich will meine Macs vom Handy aus steuern.', createdAt: ago(14) }),
      msg({ id: 'm2', projectId: P, role: 'coordinator', content: 'Mach ich. Ich habe einen Thread gestartet, der läuft auf dem Mac mini.', createdAt: ago(13) }),
      msg({ id: 'm3', projectId: P, role: 'coordinator', kind: 'thread_card', content: 'Mobile-Version entwerfen', meta: { threadId: 't-mobile' }, createdAt: ago(13) }),
      msg({ id: 'm4', projectId: P, role: 'coordinator', kind: 'decision_card', content: 'Wie spricht die iPhone-App mit deinen Macs?', meta: { decisionId: 'd-sync' }, createdAt: ago(4) }),
      msg({ id: 'tm1', projectId: P, threadId: 't-mobile', role: 'user', content: 'Entwirf die Screens für die iPhone-App: Start, Seitenleiste, Projekt, Thread, Geräte.', createdAt: ago(12) }),
      msg({ id: 'tm2', projectId: P, threadId: 't-mobile', role: 'thread', kind: 'activity', content: '14 Werkzeugaufrufe · 6 Dateien gelesen', createdAt: ago(9) }),
      msg({ id: 'tm3', projectId: P, threadId: 't-mobile', role: 'thread', kind: 'artifact', content: 'Alraune Mobile – Screens', meta: { artifactId: 'a-screens' }, createdAt: ago(6) }),
      msg({ id: 'tm4', projectId: P, threadId: 't-mobile', role: 'user', content: 'Bitte auch den Zustand „Mac schläft“ zeigen.', createdAt: ago(3) }),
      msg({ id: 'tm5', projectId: P, threadId: 't-mobile', role: 'thread', content: 'Die Screens stehen. Ich schreibe jetzt auf, wie die App über den Sync-Server und Tailscale angebunden wird.', createdAt: ago(2) }),
      msg({ id: 'ts1', projectId: P, threadId: 't-share', role: 'thread', content: 'Der Teilen-Dialog zeigt oben jetzt klar, ob und mit wem das Projekt geteilt ist. Bereit zum Prüfen.', createdAt: ago(20) }),
      msg({ id: 's1', projectId: S, role: 'user', content: 'Preise auf der Landingpage auf 2027 umstellen.', createdAt: ago(60 * 27) }),
      msg({ id: 's2', projectId: S, role: 'coordinator', content: 'Erledigt, die neuen Preise sind auf main.', createdAt: ago(60 * 26) }),
    ],
    checklist: [
      { id: 'c1', threadId: 't-mobile', position: 1, text: 'Funktionsumfang erfasst', state: 'done' },
      { id: 'c2', threadId: 't-mobile', position: 2, text: 'Screens hell und dunkel', state: 'done' },
      { id: 'c3', threadId: 't-mobile', position: 3, text: 'Geräte-Steuerung', state: 'done' },
      { id: 'c4', threadId: 't-mobile', position: 4, text: 'Technische Anbindung', state: 'doing' },
      { id: 'c5', threadId: 't-mobile', position: 5, text: 'Als Artefakt ablegen', state: 'todo' },
    ],
    decisions: [
      {
        id: 'd-sync',
        projectId: P,
        threadId: 't-mobile',
        kind: 'choice',
        question: 'Wie spricht die iPhone-App mit deinen Macs?',
        options: [
          { id: 'o1', label: 'Sync-Server + Tailscale', description: 'Status über den Server, Steuerung direkt im Tailnet', recommended: true },
          { id: 'o2', label: 'Nur Sync-Server', description: 'Geht überall, Befehle etwas langsamer' },
        ],
        recommendation: 'o1',
        status: 'open',
        answer: null,
        createdAt: ago(4),
      },
    ],
    artifacts: [
      { id: 'a-quota', projectId: P, threadId: null, title: 'Kontingent-Dashboard', kind: 'html', version: 4, createdAt: ago(60 * 3) },
      { id: 'a-screens', projectId: P, threadId: 't-mobile', title: 'Alraune Mobile – Screens', kind: 'html', version: 3, createdAt: ago(6) },
      { id: 'a-sync', projectId: P, threadId: null, title: 'Architektur Sync', kind: 'markdown', version: 2, createdAt: ago(60 * 48) },
      { id: 'a-press', projectId: S, threadId: null, title: 'Pressetext 2027', kind: 'markdown', version: 1, createdAt: ago(60 * 27) },
    ],
    live: {
      threadId: 't-mobile',
      messageId: 'tm5',
      chunks: [
        '\n\nIch lese src/main/handoff/devices.ts',
        ' und suche den Peer-Server …',
        '\n3 Treffer in src/main.',
        '\n\nSchreibe docs/mobile/anbindung.md',
        ' – 212 Zeilen.',
        '\n\nAls Nächstes: Zustand „Mac schläft“ in der Geräteliste.',
      ],
    },
  }
}

function macBookWorld(): World {
  const D = 'p-dyno'
  const N = 'p-nexus'
  return {
    status: { deviceName: 'MacBook Pro', appVersion: '0.9.2', platform: 'macOS 27', cpuPercent: 71, memUsedGb: 11, memTotalGb: 24 },
    projects: [
      { id: D, name: 'dyno-backend', color: '#bf2b28', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(3) },
      { id: N, name: 'nexus', color: '#8a5cf6', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(41) },
      // Läuft gerade auf dem Mac mini: hier nur lesbar, die App bietet den Wechsel an
      { id: 'p-alraune', name: 'alraune', color: '#3e63ff', pinned: true, archived: false, lockedByDevice: 'Mac mini', updatedAt: ago(60 * 6) },
    ],
    threads: [
      thread({ id: 't-rente', projectId: D, title: 'Rentenrechner: Tests reparieren', status: 'running', harness: 'codex', model: 'gpt-5.5', effort: 'high', branch: 'codex/rentenrechner', stepText: 'npm test – 3 von 41 rot', createdAt: ago(3), updatedAt: ago(1) }),
      thread({ id: 't-migr', projectId: D, title: 'Migration Arbeitgeber-Felder', status: 'needs_you', harness: 'claude-code', model: 'opus', effort: 'high', stepText: 'Frage zur Prod-Datenbank', unread: true, createdAt: ago(50), updatedAt: ago(9) }),
      thread({ id: 't-expose', projectId: N, title: 'Bildstrecke für Exposé', status: 'done', harness: 'gemini', createdAt: ago(41 + 60), updatedAt: ago(41) }),
    ],
    messages: [
      msg({ id: 'dm1', projectId: D, role: 'user', content: 'Die Tests im Rentenrechner sind rot, bitte reparieren.', createdAt: ago(4) }),
      msg({ id: 'dm2', projectId: D, role: 'coordinator', kind: 'thread_card', content: 'Rentenrechner: Tests reparieren', meta: { threadId: 't-rente' }, createdAt: ago(3) }),
      msg({ id: 'dm3', projectId: D, role: 'coordinator', kind: 'decision_card', content: 'Migration auf der Dev-Datenbank ausführen?', meta: { decisionId: 'd-migr' }, createdAt: ago(9) }),
      msg({ id: 'rm1', projectId: D, threadId: 't-rente', role: 'thread', content: 'Drei Tests scheitern am neuen Rundungsmodus. Ich passe die Erwartungen an.', createdAt: ago(2) }),
      msg({ id: 'mm1', projectId: D, threadId: 't-migr', role: 'thread', content: 'Die Migration ist geschrieben. Soll ich sie gegen die Dev-Datenbank laufen lassen?', createdAt: ago(9) }),
      msg({ id: 'nm1', projectId: N, role: 'coordinator', content: 'Die Bildstrecke liegt in der Mediathek.', createdAt: ago(41) }),
    ],
    checklist: [
      { id: 'r1', threadId: 't-rente', position: 1, text: 'Fehler eingegrenzt', state: 'done' },
      { id: 'r2', threadId: 't-rente', position: 2, text: 'Rundung angepasst', state: 'doing' },
      { id: 'r3', threadId: 't-rente', position: 3, text: 'Testlauf grün', state: 'todo' },
    ],
    decisions: [
      {
        id: 'd-migr',
        projectId: D,
        threadId: 't-migr',
        kind: 'permission',
        question: 'Migration auf der Dev-Datenbank ausführen?',
        options: [
          { id: 'o1', label: 'Ja, auf Dev ausführen', recommended: true },
          { id: 'o2', label: 'Nein, nur den Plan zeigen' },
        ],
        recommendation: 'o1',
        status: 'open',
        answer: null,
        createdAt: ago(9),
      },
    ],
    artifacts: [{ id: 'a-expose', projectId: N, threadId: 't-expose', title: 'Exposé Grobernhof', kind: 'file', version: 1, createdAt: ago(60 * 24 * 7) }],
    live: {
      threadId: 't-rente',
      messageId: 'rm1',
      chunks: ['\n\n› npm test', '\n  38 bestanden, 3 rot', '\n› Edit src/rente/rundung.ts', '\n› npm test', '\n  40 bestanden, 1 rot'],
    },
  }
}

const HARNESSES: HarnessInfo[] = [
  { id: 'claude-code', label: 'Claude Code', installed: true, status: 'connected', models: ['opus', 'sonnet', 'haiku'] },
  { id: 'codex', label: 'Codex', installed: true, status: 'connected', models: ['gpt-5.5', 'gpt-5.5-mini'] },
  { id: 'gemini', label: 'Gemini', installed: true, status: 'connected', models: ['gemini-3-pro', 'gemini-3-flash'] },
  { id: 'opencode', label: 'OpenCode', installed: true, status: 'not_logged_in', models: [] },
  { id: 'grok', label: 'Grok', installed: false, status: 'not_installed', models: [] },
]

function devicesFor(selfName: string): Device[] {
  const list: Device[] = [
    { id: 'dev-mini', name: 'Mac mini', hostname: 'mac-mini', tailscaleIp: '100.84.12.7', os: 'macOS', isSelf: false, online: true, leitstandRunning: true, lastSeen: ago(0) },
    { id: 'dev-mbp', name: 'MacBook Pro', hostname: 'macbook-pro', tailscaleIp: '100.84.12.3', os: 'macOS', isSelf: false, online: true, leitstandRunning: true, lastSeen: ago(0) },
    { id: 'dev-vps', name: 'VPS spacelane', hostname: 'spacelane-vps', tailscaleIp: '100.84.12.20', os: 'linux', isSelf: false, online: true, leitstandRunning: false, lastSeen: ago(0) },
    { id: 'dev-air', name: 'MacBook Air', hostname: 'macbook-air', tailscaleIp: '100.84.12.9', os: 'macOS', isSelf: false, online: false, leitstandRunning: false, lastSeen: ago(120) },
  ]
  return list.map((d) => ({ ...d, isSelf: d.name === selfName }))
}

const COORDINATOR_REPLY = 'Verstanden. Ich schaue, welcher Thread dafür passt, und melde mich, sobald ich etwas von dir brauche.'

const DEMO_CHAT_REPLY =
  'Das ist eine Beispielantwort: Die App läuft im Demo-Modus und ist noch mit keinem Mac verbunden. ' +
  'Trag unter Einstellungen → Macs deinen Mac ein (Tailscale auf dem iPhone an), dann antwortet hier Claude von deinem Mac.'

const DEMO_RULES: RoutingRule[] = [
  { id: 'r1', projectId: null, taskKind: 'frontend', harness: 'claude-code', model: 'sonnet', effort: 'medium', enabled: true, appliedCount: 42, label: 'Oberflächen-Arbeit' },
  { id: 'r2', projectId: null, taskKind: 'review', harness: 'codex', model: 'gpt-5.5', effort: 'high', enabled: true, appliedCount: 17, label: 'Reviews' },
  { id: 'r3', projectId: null, taskKind: 'research', harness: 'gemini', model: null, effort: null, enabled: false, appliedCount: 3, label: null },
]

const DEMO_QUOTA: HarnessQuota[] = [
  { harness: 'claude-code', status: 'ok', limitedUntil: null, plan: 'Max', windows: [{ label: '5 Stunden', usedPercent: 38, resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString() }, { label: '7 Tage', usedPercent: 61, resetsAt: new Date(Date.now() + 3 * 86400_000).toISOString() }], week: { runs: 184, costUsd: 212.4, inputTokens: 41_200_000, outputTokens: 2_900_000 } },
  { harness: 'codex', status: 'limited', limitedUntil: new Date(Date.now() + 40 * 60_000).toISOString(), plan: 'Pro', windows: [{ label: '5 Stunden', usedPercent: 100, resetsAt: new Date(Date.now() + 40 * 60_000).toISOString() }], week: { runs: 63, costUsd: null, inputTokens: null, outputTokens: null } },
  { harness: 'gemini', status: 'unknown', limitedUntil: null, plan: null, windows: [], week: { runs: 9, costUsd: null, inputTokens: null, outputTokens: null } },
]

function demoArtifactHtml(title: string): string {
  const esc = title.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] ?? ch)
  return `<!doctype html><html><head><meta name="viewport" content="width=device-width,initial-scale=1"><style>
body{font-family:-apple-system,system-ui;margin:0;padding:24px;background:#f6f7f9;color:#111}
h1{font-size:22px;margin:0 0 6px}p{color:#5b5f6a;margin:0 0 20px}
.bars{display:flex;gap:10px;align-items:flex-end;height:160px}.bars div{flex:1;background:#3e63ff;border-radius:6px}
</style></head><body><h1>${esc}</h1><p>Beispielvorschau im Demo-Modus</p>
<div class="bars"><div style="height:40%"></div><div style="height:72%"></div><div style="height:58%"></div><div style="height:95%"></div></div></body></html>`
}

export class DemoTransport implements Transport {
  readonly kind = 'demo' as const
  private world: World
  private seq = 0
  private readonly bootId = newId('demo-boot')
  private queue: { seq: number; e: RemoteEvent }[] = []
  private waiters = new Set<() => void>()
  private liveTimer: ReturnType<typeof setInterval> | null = null

  private comments: ArtifactComment[] = []
  private connectors: ConnectorSummary[] = [
    { id: 'c-github', name: 'GitHub', enabled: true, status: 'ok', statusDetail: null, toolCount: 26 },
    { id: 'c-notion', name: 'Notion', enabled: true, status: 'ok', statusDetail: null, toolCount: 14 },
    { id: 'c-figma', name: 'Figma', enabled: false, status: 'unknown', statusDetail: null, toolCount: 9 },
    { id: 'c-mongo', name: 'MongoDB (Dev)', enabled: true, status: 'error', statusDetail: 'Verbindung abgelehnt', toolCount: 0 },
  ]
  private skills: SkillView[] = [
    { name: 'graphify', description: 'Beliebige Eingaben in einen Wissensgraphen verwandeln', source: '~/.claude/skills', enabled: true, missing: false },
    { name: 'deploy', description: 'Deploy über GitHub Actions und docker compose auf dem VPS', source: '~/.claude/skills', enabled: true, missing: false },
    { name: 'pdf', description: 'PDFs lesen, zusammenführen und ausfüllen', source: 'Plugin anthropic-skills', enabled: false, missing: false },
  ]
  private plugins: PluginView[] = [
    { id: 'pl-ui', name: 'ui-ux-pro-max', marketplace: 'claude-plugins', version: '2.4.0', description: 'UI/UX-Wissen für Web und Mobile', enabled: true, missing: false },
    { id: 'pl-game', name: 'gamedev', marketplace: 'claude-plugins', version: '1.1.0', description: 'Skills für Spieleentwicklung', enabled: false, missing: false },
  ]

  constructor(readonly name: string) {
    this.world = name === 'MacBook Pro' ? macBookWorld() : macMiniWorld()
  }

  async artifactCall(): Promise<unknown> {
    return { ok: false, code: 'unavailable', message: 'Im Demo-Modus gibt es keine Live-Daten' }
  }

  async artifactPreview(artifactId: string): Promise<{ html: string } | null> {
    const art = this.world.artifacts.find((x) => x.id === artifactId)
    if (!art) return null
    return { html: demoArtifactHtml(art.title) }
  }

  private emit(e: RemoteEvent) {
    this.seq += 1
    this.queue.push({ seq: this.seq, e })
    if (this.queue.length > 500) this.queue.splice(0, this.queue.length - 500)
    for (const w of [...this.waiters]) w()
  }

  /** Laufenden Thread live weiterschreiben lassen, solange jemand zuhört. */
  private ensureLive() {
    if (this.liveTimer) return
    this.liveTimer = setInterval(() => {
      const live = this.world.live
      const chunk = live?.chunks.shift()
      if (!live || chunk === undefined) {
        if (this.liveTimer) clearInterval(this.liveTimer)
        return
      }
      const t = this.world.threads.find((x) => x.id === live.threadId)
      if (!t || t.status !== 'running') return
      const m = this.world.messages.find((x) => x.id === live.messageId)
      if (m) m.content += chunk
      this.emit({ type: 'message.delta', projectId: t.projectId, threadId: t.id, messageId: live.messageId, text: chunk })
    }, 3500)
  }

  private thread(id: string): Thread {
    const t = this.world.threads.find((x) => x.id === id)
    if (!t) throw new RemoteCallError('Thread nicht gefunden', 400)
    return t
  }

  private touchThread(t: Thread, patch: Partial<Thread>) {
    Object.assign(t, patch, { updatedAt: new Date().toISOString() })
    this.emit({ type: 'thread.updated', projectId: t.projectId, threadId: t.id })
  }

  private assertUnlocked(projectId: string) {
    const p = this.world.projects.find((x) => x.id === projectId)
    if (p?.lockedByDevice) throw new RemoteCallError(`Das Projekt läuft gerade auf ${p.lockedByDevice}.`, 400)
  }

  private addMessage(m: Message) {
    this.world.messages.push(m)
    this.emit({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: m })
  }

  /** Antwort Wort für Wort als message.delta streamen. */
  private stream(m: Message, text: string, done?: () => void) {
    const words = text.split(/(?<= )/)
    const timer = setInterval(() => {
      const w = words.shift()
      if (w === undefined) {
        clearInterval(timer)
        done?.()
        return
      }
      m.content += w
      this.emit({ type: 'message.delta', projectId: m.projectId, threadId: m.threadId, messageId: m.id, text: w })
    }, 90)
  }

  async hello(): Promise<Hello> {
    return { app: 'leitstand', version: 1, protocol: 1, deviceName: this.name }
  }

  async call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    await new Promise((r) => setTimeout(r, 120))
    return this.dispatch(channel, args as unknown[]) as Result<C>
  }

  private dispatch(channel: RemoteChannel, a: unknown[]): unknown {
    const w = this.world
    const s = (i: number) => String(a[i])
    switch (channel) {
      case 'remote.status': {
        const active = w.threads.filter((t) => ['running', 'queued', 'needs_you', 'review'].includes(t.status))
        return { ...w.status, runningThreads: active.filter((t) => t.status === 'running').length, activeThreads: active } satisfies RemoteStatus
      }
      case 'projects.list':
        return w.projects
      case 'inbox.ensure': {
        let inbox = w.projects.find((p) => p.id === INBOX_PROJECT_ID)
        if (!inbox) {
          inbox = { id: INBOX_PROJECT_ID, name: INBOX_NAME, color: '#8B8B93', pinned: false, archived: false, lockedByDevice: null, updatedAt: new Date().toISOString() }
          w.projects.push(inbox)
        }
        return inbox
      }
      case 'chat.list':
        return w.messages.filter((m) => m.projectId === s(0) && m.threadId === null)
      case 'chat.send': {
        this.assertUnlocked(s(0))
        const projectId = s(0)
        this.addMessage(msg({ id: newId('m'), projectId, role: 'user', content: s(1), createdAt: new Date().toISOString() }))
        this.emit({ type: 'coordinator.busy', projectId, busy: true })
        setTimeout(() => {
          const reply = msg({ id: newId('m'), projectId, role: 'coordinator', content: '', createdAt: new Date().toISOString() })
          this.addMessage(reply)
          this.stream(reply, COORDINATOR_REPLY, () => this.emit({ type: 'coordinator.busy', projectId, busy: false }))
        }, 900)
        return null
      }
      case 'chat.stop':
        this.emit({ type: 'coordinator.busy', projectId: s(0), busy: false })
        return null
      case 'threads.list':
        return w.threads.filter((t) => t.projectId === s(0))
      case 'threads.get': {
        const t = this.thread(s(0))
        return {
          thread: t,
          messages: w.messages.filter((m) => m.threadId === t.id),
          checklist: w.checklist.filter((c) => c.threadId === t.id).sort((x, y) => x.position - y.position),
          decisions: w.decisions.filter((d) => d.threadId === t.id),
        }
      }
      case 'threads.start': {
        const input = a[0] as StartThreadInput
        this.assertUnlocked(input.projectId)
        const t = thread({
          id: newId('t'),
          projectId: input.projectId,
          title: input.title,
          status: 'running',
          harness: input.harness ?? 'claude-code',
          model: input.model ?? null,
          effort: input.effort ?? null,
          stepText: 'startet …',
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        w.threads.push(t)
        this.addMessage(msg({ id: newId('m'), projectId: t.projectId, threadId: t.id, role: 'user', content: input.prompt, createdAt: t.createdAt }))
        this.addMessage(msg({ id: newId('m'), projectId: t.projectId, role: 'coordinator', kind: 'thread_card', content: t.title, meta: { threadId: t.id }, createdAt: t.createdAt }))
        setTimeout(() => {
          const reply = msg({ id: newId('m'), projectId: t.projectId, threadId: t.id, role: 'thread', content: '', createdAt: new Date().toISOString() })
          this.addMessage(reply)
          // Ein Chat ohne Projekt hat kein Repo: dort antwortet die Demo wie ein normaler Chat und wird fertig
          if (t.projectId === INBOX_PROJECT_ID)
            this.stream(reply, DEMO_CHAT_REPLY, () => this.touchThread(t, { status: 'done', stepText: null }))
          else this.stream(reply, 'Ich sehe mir das Repo an und lege einen Plan an.', () => this.touchThread(t, { stepText: 'plant die Schritte' }))
        }, 1200)
        return t
      }
      case 'threads.send': {
        const t = this.thread(s(0))
        this.assertUnlocked(t.projectId)
        this.addMessage(msg({ id: newId('m'), projectId: t.projectId, threadId: t.id, role: 'user', content: s(1), createdAt: new Date().toISOString() }))
        this.touchThread(t, { status: 'running', stepText: 'liest deine Nachricht' })
        return null
      }
      case 'threads.stop': {
        const t = this.thread(s(0))
        this.touchThread(t, { status: 'stopped', stepText: null })
        return null
      }
      case 'threads.markRead': {
        const t = this.thread(s(0))
        if (t.unread) this.touchThread(t, { unread: false })
        return null
      }
      case 'decisions.list':
        return w.decisions.filter((d) => d.projectId === s(0))
      case 'decisions.answer': {
        const d = w.decisions.find((x) => x.id === s(0))
        if (!d) throw new RemoteCallError('Entscheidung nicht gefunden', 400)
        if (d.status !== 'open') throw new RemoteCallError('Die Entscheidung ist schon getroffen.', 400)
        d.status = 'answered'
        d.answer = s(1)
        this.emit({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId: d.id })
        const label = d.options.find((o) => o.id === d.answer)?.label ?? d.answer
        this.addMessage(msg({ id: newId('m'), projectId: d.projectId, role: 'coordinator', content: `Übernommen: ${label}. Ich gebe es an den Thread weiter.`, createdAt: new Date().toISOString() }))
        if (d.threadId) {
          const t = w.threads.find((x) => x.id === d.threadId)
          if (t && t.status === 'needs_you') this.touchThread(t, { status: 'running', stepText: 'macht weiter' })
        }
        return null
      }
      case 'harness.list':
        return HARNESSES
      case 'artifacts.list':
        return w.artifacts.filter((x) => x.projectId === s(0))
      case 'devices.list':
      case 'devices.refresh':
        return devicesFor(this.name)
      case 'handoff.start': {
        const projectId = s(0)
        const target = devicesFor(this.name).find((d) => d.id === s(1))
        if (!target?.leitstandRunning) throw new RemoteCallError('Auf dem Zielgerät läuft Alraune nicht.', 400)
        this.assertUnlocked(projectId)
        const phases = ['Arbeitsstand sichern', 'Worktrees packen', 'Übertragen', 'Auf dem Zielgerät öffnen']
        phases.forEach((phase, i) =>
          setTimeout(() => {
            this.emit({ type: 'handoff.progress', projectId, phase, percent: Math.round(((i + 1) / phases.length) * 100) })
            if (i === phases.length - 1) {
              const p = w.projects.find((x) => x.id === projectId)
              if (p) p.lockedByDevice = target.name
              this.emit({ type: 'project.updated', projectId })
            }
          }, 700 * (i + 1))
        )
        return null
      }
      case 'threads.setModel': {
        const t = this.thread(s(0))
        this.touchThread(t, { model: (a[1] as string | null) ?? null, effort: (a[2] as string | null) ?? null })
        return t
      }
      case 'threads.moveTargets': {
        const t = this.thread(s(0))
        return w.projects
          .filter((p) => p.id !== t.projectId)
          .map((p) => ({ projectId: p.id, name: p.name, color: p.color, blocked: p.lockedByDevice ? `läuft auf ${p.lockedByDevice}` : null, mode: 'copy', note: null }))
      }
      case 'threads.move': {
        const t = this.thread(s(0))
        const from = t.projectId
        t.projectId = s(1)
        for (const m of w.messages) if (m.threadId === t.id) m.projectId = s(1)
        this.emit({ type: 'thread.updated', projectId: from, threadId: t.id })
        this.touchThread(t, {})
        return { thread: t, mode: 'copy', notes: [] }
      }
      case 'hub.artifacts.versions': {
        const art = w.artifacts.find((x) => x.id === s(0))
        if (!art) throw new RemoteCallError('Artefakt nicht gefunden', 400)
        return Array.from({ length: art.version }, (_, i) => ({
          id: `${art.id}-v${art.version - i}`,
          artifactId: art.id,
          version: art.version - i,
          note: i === 0 ? 'Aktueller Stand' : null,
          summary: i === 0 ? 'Dunkler Modus ergänzt' : i === 1 ? 'Geräte-Seite überarbeitet' : 'Erste Fassung',
          author: 'Claude Code',
          createdAt: ago(10 + i * 90),
        }))
      }
      case 'hub.artifacts.comments':
        return this.comments.filter((x) => x.artifactId === s(0))
      case 'hub.artifacts.comment': {
        const art = w.artifacts.find((x) => x.id === s(0))
        if (!art) throw new RemoteCallError('Artefakt nicht gefunden', 400)
        const c = {
          id: newId('c'), artifactId: art.id, version: art.version, body: s(1), deliveredTo: art.threadId ? ('thread' as const) : ('chat' as const),
          threadId: art.threadId, error: null, createdAt: new Date().toISOString(), resolvedAt: null, resolution: null, parentId: null,
          author: 'user' as const, draft: false,
        }
        this.comments.push(c)
        if (art.threadId) this.addMessage(msg({ id: newId('m'), projectId: art.projectId, threadId: art.threadId, role: 'user', content: `Kommentar zu „${art.title}“: ${c.body}`, createdAt: c.createdAt }))
        return c
      }
      case 'hub.artifacts.thumbnail':
        return null
      case 'hub.connectors.list':
        return this.connectors
      case 'hub.connectors.setEnabled': {
        const c = this.connectors.find((x) => x.id === s(0))
        if (!c) throw new RemoteCallError('Connector nicht gefunden', 400)
        c.enabled = a[1] === true
        return c
      }
      case 'hub.skills.list':
        return this.skills
      case 'hub.skills.setEnabled': {
        const k = this.skills.find((x) => x.name === s(0))
        if (!k) throw new RemoteCallError('Skill nicht gefunden', 400)
        k.enabled = a[1] === true
        return k
      }
      case 'hub.plugins.list':
        return this.plugins
      case 'hub.plugins.setEnabled': {
        const pl = this.plugins.find((x) => x.id === s(0))
        if (!pl) throw new RemoteCallError('Plugin nicht gefunden', 400)
        pl.enabled = a[1] === true
        return pl
      }
      case 'routing.rules':
        return DEMO_RULES
      case 'quota.list':
        return DEMO_QUOTA
      case 'permissions.global.get':
        return { level: 'workspace', sensitive: { outsideWrite: false, sudo: false, publish: false, credentials: false, system: false, remote: true }, updatedAt: ago(60 * 24) }
      case 'attachments.dataStart':
        return { id: newId('up') }
      case 'attachments.dataAppend':
        return true
      case 'attachments.dataAbort':
        return null
      case 'attachments.dataFinish':
        return { source: s(0), name: 'foto.jpg', path: `/Users/demo/Library/Application Support/Alraune/attachments/${s(0)}.jpg` }
    }
    throw new RemoteCallError(`Unbekannter Kanal: ${String(channel)}`, 400)
  }

  async poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse> {
    this.ensureLive()
    const collect = (): EventsResponse => ({
      bootId: this.bootId,
      seq: this.seq,
      events: this.queue.filter((q) => q.seq > after).map((q) => q.e),
      reset: (!!opts?.boot && opts.boot !== this.bootId) || after > this.seq,
    })
    const now = collect()
    if (now.reset || now.events.length || wait <= 0) return now
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer)
        this.waiters.delete(done)
        opts?.signal?.removeEventListener('abort', done)
        resolve()
      }
      const timer = setTimeout(done, Math.min(wait, 25) * 1000)
      this.waiters.add(done)
      opts?.signal?.addEventListener('abort', done)
    })
    return collect()
  }
}
