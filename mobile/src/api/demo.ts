// Demo path: believable sample data from the screen design, so the app can be shown without a Mac.
// Behaves like a Mac: calls change the state, live events run through poll() (incl. message.delta).
import type {
  Artifact,
  ChecklistItem,
  Decision,
  Device,
  EventsResponse,
  FolderListing,
  CoordinatorChoice,
  HarnessId,
  HarnessInfo,
  Hello,
  Message,
  Project,
  RunaLogEntry,
  RunaLogKind,
  RunaMandate,
  RunaMandateInput,
  RunaMessageMeta,
  RunaOverview,
  RemoteChannel,
  RemoteEvent,
  RemoteStatus,
  SidebarView,
  StartThreadInput,
  Thread,
  ArtifactComment,
  ConnectorSummary,
  HarnessQuota,
  PluginView,
  RoutingRule,
  SkillView,
} from './contract'
import { INBOX_LABEL, INBOX_PROJECT_ID } from './contract'
import { DEMO_LOGO } from './demoLogo'
import { demoArtifactPage } from './demoPages'
import { t } from '@/i18n'
import { RemoteCallError, type Args, type PollOptions, type Result, type Transport } from './transport'

export const DEMO_MACS = [
  { id: 'demo-mac-mini', name: 'Mac mini', address: '100.84.12.7' },
  { id: 'demo-macbook-pro', name: 'MacBook Pro', address: '100.84.12.3' },
] as const

const DEMO_HOME = '/Users/demo'
const DEMO_FOLDERS = `${DEMO_HOME}/Projects`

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
  sidebar: Omit<SidebarView, 'images'>
  /** Project id → own image */
  images: Record<string, string>
  /** Threads that were interrupted and do not continue by themselves */
  interrupted: string[]
  /** Text that arrives piece by piece "live" in the running thread. */
  live: { threadId: string; messageId: string; chunks: string[] } | null
}

const thread = (th: Partial<Thread> & Pick<Thread, 'id' | 'projectId' | 'title' | 'status' | 'harness'>): Thread => ({
  model: null,
  effort: null,
  branch: null,
  stepText: null,
  unread: false,
  createdAt: ago(60),
  updatedAt: ago(5),
  ...th,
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
  const S = 'p-website'
  return {
    status: { deviceName: 'Mac mini', appVersion: '0.9.2', platform: 'macOS 27', cpuPercent: 34, memUsedGb: 18, memTotalGb: 32 },
    projects: [
      { id: P, name: 'alraune', color: '#3e63ff', pinned: true, archived: false, lockedByDevice: null, updatedAt: ago(4) },
      { id: 'p-podcast', name: 'Podcast', color: '#f5a524', pinned: true, archived: false, lockedByDevice: null, updatedAt: ago(60 * 30) },
      { id: 'p-recipes', name: 'Family recipes', color: '#bf2b28', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(60 * 50) },
      { id: S, name: 'website', color: '#2fbf71', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(60 * 26) },
    ],
    threads: [
      thread({ id: 't-mobile', projectId: P, title: t('Design mobile version'), status: 'running', harness: 'claude-code', model: 'opus', effort: 'high', branch: 'claude/mobile', stepText: t('reading DevicesSettings.tsx'), createdAt: ago(12), updatedAt: ago(1) }),
      thread({ id: 't-share', projectId: P, title: t('Reworked share dialog'), status: 'review', harness: 'claude-code', model: 'sonnet', effort: 'medium', branch: 'claude/share-dialog', stepText: t('+184 −62 · 7 files'), unread: true, createdAt: ago(80), updatedAt: ago(20) }),
      thread({ id: 't-onboard', projectId: P, title: t('First-launch check tests harnesses'), status: 'done', harness: 'codex', model: 'gpt-5.5', effort: 'medium', createdAt: ago(60 * 5), updatedAt: ago(60 * 4) }),
      thread({ id: 't-art', projectId: P, title: t('Artifacts per document type'), status: 'done', harness: 'claude-code', model: 'opus', createdAt: ago(60 * 30), updatedAt: ago(60 * 28) }),
      thread({ id: 't-coord', projectId: P, title: t('Coordinator without thread IDs'), status: 'done', harness: 'gemini', createdAt: ago(60 * 50), updatedAt: ago(60 * 49) }),
      thread({ id: 't-landing', projectId: S, title: t('Landing page: update prices'), status: 'done', harness: 'claude-code', model: 'sonnet', createdAt: ago(60 * 27), updatedAt: ago(60 * 26) }),
      thread({ id: 't-gift', projectId: INBOX_PROJECT_ID, title: t('Birthday present for Mia'), status: 'done', harness: 'claude-code', model: 'sonnet', createdAt: ago(60 * 3), updatedAt: ago(60 * 3) }),
      thread({ id: 't-pasta', projectId: INBOX_PROJECT_ID, title: t('Pasta for eight people'), status: 'done', harness: 'claude-code', model: 'sonnet', createdAt: ago(60 * 75), updatedAt: ago(60 * 75) }),
      thread({ id: 't-blog', projectId: S, title: t('Tailscale blog post'), status: 'stopped', harness: 'opencode', createdAt: ago(60 * 28), updatedAt: ago(60 * 27) }),
    ],
    messages: [
      msg({ id: 'm1', projectId: P, role: 'user', content: t('Can you design a mobile version in parallel? I want to control my Macs from my phone.'), createdAt: ago(14) }),
      msg({ id: 'm2', projectId: P, role: 'coordinator', content: t('On it. I started a thread, it’s running on the Mac mini.'), createdAt: ago(13) }),
      msg({ id: 'm3', projectId: P, role: 'coordinator', kind: 'thread_card', content: t('Design mobile version'), meta: { threadId: 't-mobile' }, createdAt: ago(13) }),
      msg({ id: 'm4', projectId: P, role: 'coordinator', kind: 'decision_card', content: t('How does the iPhone app talk to your Macs?'), meta: { decisionId: 'd-sync' }, createdAt: ago(4) }),
      msg({ id: 'tm1', projectId: P, threadId: 't-mobile', role: 'user', content: t('Design the screens for the iPhone app: home, sidebar, project, thread, devices.'), createdAt: ago(12) }),
      ...['Read', 'Read', 'Grep', 'Edit', 'Edit', 'mcp__leitstand__sim_tap', 'mcp__leitstand__sim_screenshot'].map((name, i) =>
        msg({ id: `tm2-${i}`, projectId: P, threadId: 't-mobile', role: 'thread', kind: 'tool_use', content: name.startsWith('mcp__') ? name : `${name} mobile/src/app/index.tsx`, meta: { name, toolId: `tm2-${i}` }, createdAt: ago(9) })
      ),
      msg({ id: 'tm3', projectId: P, threadId: 't-mobile', role: 'thread', kind: 'artifact', content: t('Alraune Mobile – screens'), meta: { artifactId: 'a-screens' }, createdAt: ago(6) }),
      msg({ id: 'tm4', projectId: P, threadId: 't-mobile', role: 'user', content: t('Please also show the “Mac asleep” state.'), createdAt: ago(3) }),
      msg({ id: 'tm5', projectId: P, threadId: 't-mobile', role: 'thread', content: t('The screens are done. Now I’m writing down how the app connects via the sync server and Tailscale.'), createdAt: ago(2) }),
      msg({ id: 'ts1', projectId: P, threadId: 't-share', role: 'thread', content: t('The share dialog now clearly shows at the top whether and with whom the project is shared. Ready for review.'), createdAt: ago(20) }),
      msg({ id: 'tg1', projectId: INBOX_PROJECT_ID, threadId: 't-gift', role: 'user', content: t('What do I give a ten-year-old who loves dinosaurs?'), createdAt: ago(60 * 3 + 1) }),
      msg({ id: 'tg2', projectId: INBOX_PROJECT_ID, threadId: 't-gift', role: 'thread', content: t('A fossil dig kit is a safe choice: she uncovers the skeleton herself and can put it on the shelf afterwards.'), createdAt: ago(60 * 3) }),
      msg({ id: 'tp1', projectId: INBOX_PROJECT_ID, threadId: 't-pasta', role: 'user', content: t('How much pasta do I need for eight people?'), createdAt: ago(60 * 75 + 1) }),
      msg({ id: 'tp2', projectId: INBOX_PROJECT_ID, threadId: 't-pasta', role: 'thread', content: t('About one kilogram of dry pasta, so 125 g per person as a main course.'), createdAt: ago(60 * 75) }),
      msg({ id: 'tb1', projectId: S, threadId: 't-blog', role: 'user', content: t('Write a blog post about working on the road with Tailscale.'), createdAt: ago(60 * 28) }),
      msg({ id: 'tb2', projectId: S, threadId: 't-blog', role: 'system', kind: 'status', content: t('Interrupted because Alraune was closed.'), meta: { interrupted: true }, createdAt: ago(60 * 27) }),
      msg({ id: 's1', projectId: S, role: 'user', content: t('Switch the prices on the landing page to 2027.'), createdAt: ago(60 * 27) }),
      msg({ id: 's2', projectId: S, role: 'coordinator', content: t('Done, the new prices are on main.'), createdAt: ago(60 * 26) }),
      msg({
        id: 's3', projectId: S, role: 'coordinator', content: t('One price is still old.'), createdAt: ago(20),
        meta: {
          runa: {
            verdict: 'back', headline: t('One price is still old.'), text: t('I read the page like someone who has never seen it.'),
            objections: [{ text: t('The footer still says 2026.'), evidence: 'src/footer.html:12' }],
            toCoordinator: t('Please change the footer.'), handedOver: false, goalProposal: '', role: 'customer', harness: 'codex', called: true,
          } satisfies RunaMessageMeta,
        },
      }),
    ],
    checklist: [
      { id: 'c1', threadId: 't-mobile', position: 1, text: t('Feature scope captured'), state: 'done' },
      { id: 'c2', threadId: 't-mobile', position: 2, text: t('Screens light and dark'), state: 'done' },
      { id: 'c3', threadId: 't-mobile', position: 3, text: t('Device control'), state: 'done' },
      { id: 'c4', threadId: 't-mobile', position: 4, text: t('Technical integration'), state: 'doing' },
      { id: 'c5', threadId: 't-mobile', position: 5, text: t('Save as artifact'), state: 'todo' },
    ],
    decisions: [
      {
        id: 'd-sync',
        projectId: P,
        threadId: 't-mobile',
        kind: 'choice',
        question: t('How does the iPhone app talk to your Macs?'),
        meta: {
          ask: {
            question: t('How does the iPhone app talk to your Macs?'),
            explanation: t('Over the server the status is there right away. Commands take the **direct way** to the Mac.'),
            background: t('Both ways are encrypted. Tailscale has to be signed in on the phone once; without it the app still shows everything from the last sync.'),
          },
        },
        options: [
          { id: 'o1', label: t('Sync server + Tailscale'), description: t('Status via the server, control directly in the tailnet'), recommended: true },
          { id: 'o2', label: t('Sync server only'), description: t('Works everywhere, commands a bit slower') },
        ],
        recommendation: 'o1',
        status: 'open',
        answer: null,
        createdAt: ago(4),
      },
    ],
    // As dragged on the desktop: not by name and not by last activity
    sidebar: {
      order: ['p-podcast', P],
      symbols: { 'p-podcast': 'music', [S]: 'globe' },
      sort: 'updated',
      unread: [],
      seen: {},
      opened: [
        { key: 'a-quota', title: t('Weekly dashboard'), projectId: P, type: 'design', at: ago(60 * 3) },
        { key: 'a-press', title: t('Press release 2027'), projectId: S, type: 'document', at: ago(60 * 27) },
      ],
      pins: [{ key: 'a-sync', title: t('Sync architecture'), projectId: P, type: 'document', at: ago(60 * 48) }],
    },
    images: { [P]: DEMO_LOGO },
    interrupted: ['t-blog'],
    artifacts: [
      { id: 'a-quota', projectId: P, threadId: null, title: t('Weekly dashboard'), kind: 'html', version: 4, createdAt: ago(60 * 3) },
      { id: 'a-screens', projectId: P, threadId: 't-mobile', title: t('Alraune Mobile – screens'), kind: 'html', version: 3, createdAt: ago(6) },
      { id: 'a-sync', projectId: P, threadId: null, title: t('Sync architecture'), kind: 'markdown', version: 2, createdAt: ago(60 * 48) },
      { id: 'a-press', projectId: S, threadId: null, title: t('Press release 2027'), kind: 'markdown', version: 1, createdAt: ago(60 * 27) },
    ],
    live: {
      threadId: 't-mobile',
      messageId: 'tm5',
      chunks: [
        t('\n\nReading src/main/handoff/devices.ts'),
        t(' and looking for the peer server …'),
        t('\n3 matches in src/main.'),
        t('\n\nWriting docs/mobile/connection.md'),
        t(' – 212 lines.'),
        t('\n\nNext: “Mac asleep” state in the device list.'),
      ],
    },
  }
}

function macBookWorld(): World {
  const D = 'p-shop'
  const N = 'p-foto'
  return {
    status: { deviceName: 'MacBook Pro', appVersion: '0.9.2', platform: 'macOS 27', cpuPercent: 71, memUsedGb: 11, memTotalGb: 24 },
    projects: [
      { id: D, name: 'shop-backend', color: '#bf2b28', pinned: true, archived: false, lockedByDevice: null, updatedAt: ago(3) },
      { id: N, name: t('photo-studio'), color: '#8a5cf6', pinned: false, archived: false, lockedByDevice: null, updatedAt: ago(41) },
      // Currently running on the Mac mini: read-only here, the app offers to switch
      { id: 'p-alraune', name: 'alraune', color: '#3e63ff', pinned: true, archived: false, lockedByDevice: 'Mac mini', updatedAt: ago(60 * 6) },
    ],
    threads: [
      thread({ id: 't-cart', projectId: D, title: t('Cart: fix tests'), status: 'running', harness: 'codex', model: 'gpt-5.5', effort: 'high', branch: 'codex/cart-tests', stepText: t('npm test – 3 of 41 red'), createdAt: ago(3), updatedAt: ago(1) }),
      thread({ id: 't-migr', projectId: D, title: t('Customer fields migration'), status: 'needs_you', harness: 'claude-code', model: 'opus', effort: 'high', stepText: t('Question about the prod database'), unread: true, createdAt: ago(50), updatedAt: ago(9) }),
      thread({ id: 't-expose', projectId: N, title: t('Photo series for the exposé'), status: 'done', harness: 'gemini', createdAt: ago(41 + 60), updatedAt: ago(41) }),
    ],
    messages: [
      msg({ id: 'dm1', projectId: D, role: 'user', content: t('The cart tests are red, please fix them.'), createdAt: ago(4) }),
      msg({ id: 'dm2', projectId: D, role: 'coordinator', kind: 'thread_card', content: t('Cart: fix tests'), meta: { threadId: 't-cart' }, createdAt: ago(3) }),
      msg({ id: 'dm3', projectId: D, role: 'coordinator', kind: 'decision_card', content: t('Run the migration on the dev database?'), meta: { decisionId: 'd-migr' }, createdAt: ago(9) }),
      msg({ id: 'rm1', projectId: D, threadId: 't-cart', role: 'thread', content: t('Three tests fail on the new rounding mode. I’m adjusting the expectations.'), createdAt: ago(2) }),
      msg({ id: 'mm1', projectId: D, threadId: 't-migr', role: 'thread', content: t('The migration is written. Should I run it against the dev database?'), createdAt: ago(9) }),
      msg({ id: 'nm1', projectId: N, role: 'coordinator', content: t('The photo series is in the media library.'), createdAt: ago(41) }),
    ],
    checklist: [
      { id: 'r1', threadId: 't-cart', position: 1, text: t('Narrowed down the bug'), state: 'done' },
      { id: 'r2', threadId: 't-cart', position: 2, text: t('Adjusted rounding'), state: 'doing' },
      { id: 'r3', threadId: 't-cart', position: 3, text: t('Test run green'), state: 'todo' },
    ],
    decisions: [
      {
        id: 'd-migr',
        projectId: D,
        threadId: 't-migr',
        kind: 'permission',
        question: t('Run the migration on the dev database?'),
        options: [
          { id: 'o1', label: t('Yes, run on dev'), recommended: true },
          { id: 'o2', label: t('No, just show the plan') },
        ],
        recommendation: 'o1',
        status: 'open',
        answer: null,
        createdAt: ago(9),
      },
    ],
    sidebar: { order: ['p-shop', 'p-alraune'], symbols: { 'p-foto': 'sparkles' }, sort: 'updated', unread: [], seen: {}, opened: [], pins: [] },
    images: {},
    interrupted: [],
    artifacts: [{ id: 'a-expose', projectId: N, threadId: 't-expose', title: t('House exposé'), kind: 'file', version: 1, createdAt: ago(60 * 24 * 7) }],
    live: {
      threadId: 't-cart',
      messageId: 'rm1',
      chunks: ['\n\n› npm test', t('\n  38 passed, 3 red'), '\n› Edit src/cart/rounding.ts', '\n› npm test', t('\n  40 passed, 1 red')],
    },
  }
}

const HARNESSES: HarnessInfo[] = [
  { id: 'claude-code', label: 'Claude Code', installed: true, status: 'connected', models: ['opus', 'sonnet', 'haiku'],
    accounts: [
      { id: 'main', label: 'Max', isDefault: true, status: 'connected', plan: 'Claude Max' },
      { id: 'team', label: 'Team', isDefault: false, status: 'connected', plan: 'Claude Team' },
    ] },
  { id: 'codex', label: 'Codex', installed: true, status: 'connected', models: ['gpt-5.5', 'gpt-5.5-mini'] },
  { id: 'gemini', label: 'Gemini', installed: true, status: 'connected', models: ['gemini-3-pro', 'gemini-3-flash'] },
  { id: 'opencode', label: 'OpenCode', installed: true, status: 'not_logged_in', models: [] },
  { id: 'grok', label: 'Grok', installed: false, status: 'not_installed', models: [] },
]

function devicesFor(selfName: string): Device[] {
  const list: Device[] = [
    { id: 'dev-mini', name: 'Mac mini', hostname: 'mac-mini', tailscaleIp: '100.84.12.7', os: 'macOS', isSelf: false, online: true, leitstandRunning: true, lastSeen: ago(0) },
    { id: 'dev-mbp', name: 'MacBook Pro', hostname: 'macbook-pro', tailscaleIp: '100.84.12.3', os: 'macOS', isSelf: false, online: true, leitstandRunning: true, lastSeen: ago(0) },
    { id: 'dev-vps', name: 'VPS', hostname: 'vps', tailscaleIp: '100.84.12.20', os: 'linux', isSelf: false, online: true, leitstandRunning: false, lastSeen: ago(0) },
    { id: 'dev-air', name: 'MacBook Air', hostname: 'macbook-air', tailscaleIp: '100.84.12.9', os: 'macOS', isSelf: false, online: false, leitstandRunning: false, lastSeen: ago(120) },
  ]
  return list.map((d) => ({ ...d, isSelf: d.name === selfName }))
}

const coordinatorReply = () => t('Got it. I’ll see which thread fits and get back to you as soon as I need something from you.')

const demoChatReply = () =>
  t('This is a sample reply: the app is running in demo mode and is not connected to a Mac yet. Add your Mac under Settings → Macs (with Tailscale on the iPhone turned on), and Claude on your Mac will answer here.')

const demoRules = (): RoutingRule[] => [
  { id: 'r1', projectId: null, taskKind: 'frontend', harness: 'claude-code', model: 'sonnet', effort: 'medium', enabled: true, appliedCount: 42, label: t('UI work') },
  { id: 'r2', projectId: null, taskKind: 'review', harness: 'codex', model: 'gpt-5.5', effort: 'high', enabled: true, appliedCount: 17, label: 'Reviews' },
  { id: 'r3', projectId: null, taskKind: 'research', harness: 'gemini', model: null, effort: null, enabled: false, appliedCount: 3, label: null },
]

const demoQuota = (): HarnessQuota[] => [
  { harness: 'claude-code', status: 'ok', limitedUntil: null, plan: 'Max', windows: [{ label: t('5 hours'), usedPercent: 38, resetsAt: new Date(Date.now() + 2 * 3600_000).toISOString() }, { label: t('7 days'), usedPercent: 61, resetsAt: new Date(Date.now() + 3 * 86400_000).toISOString() }], week: { runs: 184, costUsd: 212.4, inputTokens: 41_200_000, outputTokens: 2_900_000 } },
  { harness: 'codex', status: 'limited', limitedUntil: new Date(Date.now() + 40 * 60_000).toISOString(), plan: 'Pro', windows: [{ label: t('5 hours'), usedPercent: 100, resetsAt: new Date(Date.now() + 40 * 60_000).toISOString() }], week: { runs: 63, costUsd: null, inputTokens: null, outputTokens: null } },
  { harness: 'gemini', status: 'unknown', limitedUntil: null, plan: null, windows: [], week: { runs: 9, costUsd: null, inputTokens: null, outputTokens: null } },
]

/** Document as the Mac delivers it: plain rendered Markdown, the app adds the reading layout (artifactPage.ts). */
function demoDocumentHtml(): string {
  const p = (text: string) => t(text).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body>
<h2>${t('What this is about')}</h2>
<p>${p('Your iPhone talks **directly** to Alraune on your Macs. Nothing runs on the phone itself, so your code stays where it is.')}</p>
<h2>${t('Ways to the Mac')}</h2>
<table><thead><tr><th>${t('Way')}</th><th>${t('When')}</th><th>${t('Status')}</th></tr></thead><tbody>
<tr><td>Tailscale</td><td>${t('At home and on the road')}</td><td>${t('works')}</td></tr>
<tr><td>${t('Sync server')}</td><td>${t('Without Tailscale on the iPhone')}</td><td>${t('planned')}</td></tr></tbody></table>
<h2>${t('Next steps')}</h2>
<ul><li><input type="checkbox" disabled checked> ${t('Test the connection over mobile data')}</li><li><input type="checkbox" disabled> ${t('Write down the sync route')}</li></ul>
</body></html>`
}

const runaMandate = (m: Partial<RunaMandate> & Pick<RunaMandate, 'projectId' | 'goal'>): RunaMandate => ({
  role: 'review', persona: '', tone: 'clear', done: [], met: [], rights: 'nudge', maxRounds: 6, round: 0, status: 'active', note: '', lastLookAt: ago(20), createdAt: ago(60 * 24), updatedAt: ago(20), ...m,
})

function demoRuna(macBook: boolean): RunaOverview {
  const log = (projectId: string | null, kind: RunaLogKind, text: string, min: number): RunaLogEntry => ({ id: `rl-${projectId}-${min}`, projectId, kind, text, createdAt: ago(min) })
  const settings = { intervalMinutes: 30, fromHour: 7, toHour: 22, maxRunsPerDay: 20, rights: 'nudge' as const, harness: null, model: null, effort: null }
  if (macBook) return { settings, mandates: [], log: [], busy: [], nextLookAt: null, runsToday: 0 }
  const question = t('Should the old prices stay visible for existing customers?')
  return {
    settings,
    mandates: [
      runaMandate({
        projectId: 'p-website', role: 'customer', goal: t('Every price on the website is right and easy to find.'), status: 'waiting', note: question, round: 2,
        done: [t('All prices show 2027'), t('The price page can be read on the phone')], met: [true, false],
      }),
      runaMandate({ projectId: 'p-alraune', goal: t('The iPhone app can do everything I need on the go.'), done: [t('Threads can be started and stopped'), t('Decisions work with Face ID')], met: [true, false], round: 1 }),
    ],
    log: [
      log('p-website', 'ask', question, 20),
      log('p-alraune', 'back', t('The “Mac asleep” state is still missing.'), 50),
      log('p-alraune', 'idle', '', 80),
      log('p-website', 'fine', t('The new prices match your list.'), 110),
      log('p-alraune', 'idle', '', 140),
    ],
    busy: [],
    nextLookAt: new Date(Date.now() + 10 * 60_000).toISOString(),
    runsToday: 3,
  }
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
    { id: 'c-mongo', name: 'MongoDB (Dev)', enabled: true, status: 'error', statusDetail: t('Connection refused'), toolCount: 0 },
  ]
  private skills: SkillView[] = [
    { name: 'graphify', description: t('Turn any input into a knowledge graph'), source: '~/.claude/skills', enabled: true, missing: false },
    { name: 'deploy', description: t('Deploy via GitHub Actions and docker compose on the VPS'), source: '~/.claude/skills', enabled: true, missing: false },
    { name: 'pdf', description: t('Read, merge and fill in PDFs'), source: 'Plugin anthropic-skills', enabled: false, missing: false },
  ]
  private plugins: PluginView[] = [
    { id: 'pl-ui', name: 'ui-ux-pro-max', marketplace: 'claude-plugins', version: '2.4.0', description: t('UI/UX know-how for web and mobile'), enabled: true, missing: false },
    { id: 'pl-game', name: 'gamedev', marketplace: 'claude-plugins', version: '1.1.0', description: t('Skills for game development'), enabled: false, missing: false },
  ]

  private runa: RunaOverview
  private coordinators = new Map<string, CoordinatorChoice>()
  private projectAccounts = new Map<string, Partial<Record<HarnessId, string>>>()
  private accounts = new Map<string, string>()
  /** Model noted for a harness switch */
  private noted = new Map<string, { model: string | null; effort: string | null }>()
  private goals = new Map<string, string>()

  constructor(readonly name: string) {
    this.world = name === 'MacBook Pro' ? macBookWorld() : macMiniWorld()
    this.runa = demoRuna(name === 'MacBook Pro')
    for (const m of this.runa.mandates) this.goals.set(m.projectId, m.goal)
  }

  async artifactCall(): Promise<unknown> {
    return { ok: false, code: 'unavailable', message: t('There is no live data in demo mode') }
  }

  async artifactPreview(artifactId: string): Promise<{ html: string } | null> {
    const art = this.world.artifacts.find((x) => x.id === artifactId)
    if (!art) return null
    return { html: art.kind === 'markdown' ? demoDocumentHtml() : demoArtifactPage(art.id, art.title) }
  }

  /** Invented folders for "New project"; the Mac's own projects lie in Projects. */
  private folders = [DEMO_HOME, `${DEMO_HOME}/Desktop`, `${DEMO_HOME}/Documents`, DEMO_FOLDERS, `${DEMO_FOLDERS}/recipes`, `${DEMO_FOLDERS}/recipes/photos`, `${DEMO_FOLDERS}/weather-station`]
  private folderProjects = new Map<string, string>()

  private folderListing(path: string): FolderListing {
    if (!this.folderProjects.size)
      for (const p of this.world.projects) {
        if (p.lockedByDevice || p.id === INBOX_PROJECT_ID) continue
        this.folders.push(`${DEMO_FOLDERS}/${p.name}`)
        this.folderProjects.set(`${DEMO_FOLDERS}/${p.name}`, p.name)
      }
    const base = (p: string) => p.slice(p.lastIndexOf('/') + 1)
    const up = (p: string) => p.slice(0, p.lastIndexOf('/'))
    const place = (p: string) => ({ name: base(p), path: p })
    return {
      ...place(path),
      parent: path === DEMO_HOME ? null : up(path),
      project: this.folderProjects.get(path) ?? null,
      selectable: path !== DEMO_HOME,
      folders: this.folders.filter((p) => up(p) === path).sort().map((p) => ({ ...place(p), project: this.folderProjects.get(p) ?? null })),
      more: 0,
      places: [place(DEMO_HOME), place(DEMO_FOLDERS)],
    }
  }

  private emit(e: RemoteEvent) {
    this.seq += 1
    this.queue.push({ seq: this.seq, e })
    if (this.queue.length > 500) this.queue.splice(0, this.queue.length - 500)
    for (const w of [...this.waiters]) w()
  }

  /** Keep writing the running thread live, from the moment somebody opens it. */
  private ensureLive() {
    if (this.liveTimer) return
    this.liveTimer = setInterval(() => {
      const live = this.world.live
      const chunk = live?.chunks.shift()
      if (!live || chunk === undefined) {
        if (this.liveTimer) clearInterval(this.liveTimer)
        return
      }
      const th = this.world.threads.find((x) => x.id === live.threadId)
      if (!th || th.status !== 'running') return
      const m = this.world.messages.find((x) => x.id === live.messageId)
      if (m) m.content += chunk
      this.emit({ type: 'message.delta', projectId: th.projectId, threadId: th.id, messageId: live.messageId, text: chunk })
    }, 3500)
  }

  private thread(id: string): Thread {
    const th = this.world.threads.find((x) => x.id === id)
    if (!th) throw new RemoteCallError(t('Thread not found'), 400)
    return th
  }

  private runaLog(projectId: string | null, kind: RunaLogKind, text: string) {
    this.runa.log.unshift({ id: newId('rl'), projectId, kind, text, createdAt: new Date().toISOString() })
  }

  /** She looks for a moment, then `done` runs. */
  private runaLooks(key: string, done: () => void) {
    const projectId = key === '*' ? null : key
    this.runa.busy.push(key)
    this.emit({ type: 'runa.updated', projectId })
    setTimeout(() => {
      // Stopped in the meantime
      if (!this.runa.busy.includes(key)) return
      this.runa.busy = this.runa.busy.filter((x) => x !== key)
      this.runa.runsToday += 1
      done()
      this.emit({ type: 'runa.updated', projectId })
    }, 2500)
  }

  private mandate(projectId: string): RunaMandate {
    const m = this.runa.mandates.find((x) => x.projectId === projectId)
    if (!m) throw new RemoteCallError(t('Runa has no task in this project'), 400)
    return m
  }

  private touchThread(th: Thread, patch: Partial<Thread>) {
    Object.assign(th, patch, { updatedAt: new Date().toISOString() })
    this.emit({ type: 'thread.updated', projectId: th.projectId, threadId: th.id })
  }

  private assertUnlocked(projectId: string) {
    const p = this.world.projects.find((x) => x.id === projectId)
    if (p?.lockedByDevice) throw new RemoteCallError(t('The project is currently running on {device}.', { device: p.lockedByDevice }), 400)
  }

  private addMessage(m: Message) {
    this.world.messages.push(m)
    this.emit({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: { ...m } }) // a copy: stream() keeps writing into m
  }

  /** Stream the answer word by word as message.delta. */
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

  /** No simulator in demo mode: remote.sim.state reports none, so nothing asks for it. */
  async mediaUrl(): Promise<string> {
    throw new RemoteCallError(t('Not available in demo mode.'), 404)
  }

  async artifactFile(): Promise<never> {
    throw new RemoteCallError(t('Not available in demo mode.'), 404)
  }

  async simPicture(): Promise<string> {
    throw new RemoteCallError(t('Not available in demo mode.'), 404)
  }

  async hello(): Promise<Hello> {
    return { app: 'leitstand', version: 1, protocol: 1, deviceName: this.name }
  }

  async call<C extends RemoteChannel>(channel: C, ...args: Args<C>): Promise<Result<C>> {
    await new Promise((r) => setTimeout(r, 120))
    return this.dispatch(channel, args as unknown[]) as Result<C>
  }

  private resume(th: Thread): void {
    this.world.interrupted = this.world.interrupted.filter((id) => id !== th.id)
    this.addMessage(msg({ id: newId('m'), projectId: th.projectId, threadId: th.id, role: 'system', kind: 'status', content: t('Continues where it was.'), createdAt: new Date().toISOString() }))
    this.touchThread(th, { status: 'running', stepText: t('reading your message') })
  }

  private dispatch(channel: RemoteChannel, a: unknown[]): unknown {
    const w = this.world
    const s = (i: number) => String(a[i])
    switch (channel) {
      case 'remote.status': {
        const active = w.threads.filter((th) => ['running', 'queued', 'needs_you', 'review'].includes(th.status))
        return { ...w.status, runningThreads: active.filter((th) => th.status === 'running').length, activeThreads: active, harnessSwitch: true, projectAccounts: true } satisfies RemoteStatus
      }
      case 'projects.list':
        return w.projects
      case 'sidebar.view':
        return { ...w.sidebar, images: Object.fromEntries(Object.keys(w.images).map((id) => [id, 'demo'])) } satisfies SidebarView
      case 'sidebar.images':
        return Object.fromEntries((a[0] as string[]).flatMap((id) => (w.images[id] ? [[id, w.images[id]]] : [])))
      case 'projects.icons':
        return w.images
      case 'projects.folders':
        return this.folderListing(a[0] === null ? DEMO_FOLDERS : s(0))
      case 'projects.makeFolder': {
        const path = `${s(0)}/${s(1).trim()}`
        if (this.folders.includes(path)) throw new RemoteCallError(t('“{name}” already exists here.', { name: s(1).trim() }), 400)
        this.folders.push(path)
        return path
      }
      case 'projects.addFolder': {
        const input = a[0] as { path: string; name: string }
        const p: Project = { id: newId('p'), name: input.name, color: '#5a9e6f', pinned: false, archived: false, lockedByDevice: null, updatedAt: new Date().toISOString() }
        w.projects.push(p)
        this.folderProjects.set(input.path, p.name)
        this.emit({ type: 'projects.changed' })
        return p
      }
      case 'inbox.ensure': {
        let inbox = w.projects.find((p) => p.id === INBOX_PROJECT_ID)
        if (!inbox) {
          inbox = { id: INBOX_PROJECT_ID, name: t(INBOX_LABEL), color: '#8B8B93', pinned: false, archived: false, lockedByDevice: null, updatedAt: new Date().toISOString() }
          w.projects.push(inbox)
        }
        return inbox
      }
      case 'chat.list':
        return w.messages.filter((m) => m.projectId === s(0) && m.threadId === null).map((m) => ({ ...m }))
      case 'chat.send': {
        this.assertUnlocked(s(0))
        const projectId = s(0)
        this.addMessage(msg({ id: newId('m'), projectId, role: 'user', content: s(1), createdAt: new Date().toISOString() }))
        this.emit({ type: 'coordinator.busy', projectId, busy: true })
        setTimeout(() => {
          const reply = msg({ id: newId('m'), projectId, role: 'coordinator', content: '', createdAt: new Date().toISOString() })
          this.addMessage(reply)
          this.stream(reply, coordinatorReply(), () => this.emit({ type: 'coordinator.busy', projectId, busy: false }))
        }, 900)
        return null
      }
      case 'chat.stop':
        this.emit({ type: 'coordinator.busy', projectId: s(0), busy: false })
        return null
      case 'messages.react': {
        const m = w.messages.find((x) => x.id === s(0))
        if (!m) throw new Error(t('Message not found'))
        const list = Array.isArray(m.meta.reactions) ? (m.meta.reactions as { emoji: string; by: string }[]) : []
        const had = list.some((r) => r.by === 'user' && r.emoji === s(1))
        m.meta = { ...m.meta, reactions: had ? list.filter((r) => !(r.by === 'user' && r.emoji === s(1))) : [...list, { emoji: s(1), by: 'user' }] }
        this.emit({ type: 'message.created', projectId: m.projectId, threadId: m.threadId, message: { ...m } })
        return { ...m }
      }
      case 'messages.delete':
      case 'messages.edit': {
        const m = w.messages.find((x) => x.id === s(0))
        if (!m || m.role !== 'user') throw new Error(t('You can only change your own messages.'))
        if (channel === 'messages.delete') w.messages = w.messages.filter((x) => x.id !== m.id)
        else m.content = s(1)
        if (m.threadId) this.emit({ type: 'thread.updated', projectId: m.projectId, threadId: m.threadId })
        else this.emit({ type: 'chat.changed', projectId: m.projectId })
        return channel === 'messages.delete' ? null : { ...m }
      }
      case 'threads.list':
        return w.threads.filter((th) => th.projectId === s(0))
      case 'threads.get': {
        const th = this.thread(s(0))
        if (th.id === w.live?.threadId) this.ensureLive()
        return {
          // A new object like from a Mac, otherwise the views do not notice the change
          thread: { ...th },
          messages: w.messages.filter((m) => m.threadId === th.id).map((m) => ({ ...m })),
          checklist: w.checklist.filter((c) => c.threadId === th.id).sort((x, y) => x.position - y.position),
          decisions: w.decisions.filter((d) => d.threadId === th.id),
        }
      }
      case 'threads.start': {
        const input = a[0] as StartThreadInput
        this.assertUnlocked(input.projectId)
        const th = thread({
          id: newId('t'),
          projectId: input.projectId,
          title: input.title,
          status: 'running',
          harness: input.harness ?? 'claude-code',
          model: input.model ?? null,
          effort: input.effort ?? null,
          stepText: t('starting …'),
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        })
        w.threads.push(th)
        this.addMessage(msg({ id: newId('m'), projectId: th.projectId, threadId: th.id, role: 'user', content: input.prompt, createdAt: th.createdAt }))
        this.addMessage(msg({ id: newId('m'), projectId: th.projectId, role: 'coordinator', kind: 'thread_card', content: th.title, meta: { threadId: th.id }, createdAt: th.createdAt }))
        setTimeout(() => {
          const reply = msg({ id: newId('m'), projectId: th.projectId, threadId: th.id, role: 'thread', content: '', createdAt: new Date().toISOString() })
          this.addMessage(reply)
          // A chat without a project has no repo: there the demo answers like a normal chat and finishes
          if (th.projectId === INBOX_PROJECT_ID)
            this.stream(reply, demoChatReply(), () => this.touchThread(th, { status: 'done', stepText: null }))
          else this.stream(reply, t('I’m looking at the repo and drafting a plan.'), () => this.touchThread(th, { stepText: t('planning the steps') }))
        }, 1200)
        return th
      }
      case 'threads.send': {
        const th = this.thread(s(0))
        this.assertUnlocked(th.projectId)
        this.addMessage(msg({ id: newId('m'), projectId: th.projectId, threadId: th.id, role: 'user', content: s(1), createdAt: new Date().toISOString() }))
        const to = (a[2] as { harness?: HarnessId } | undefined)?.harness
        const model = to ? this.noted.get(th.id) : undefined
        this.touchThread(th, { status: 'running', stepText: t('reading your message'), ...(to ? { harness: to, model: model?.model ?? null, effort: model?.effort ?? null } : {}) })
        setTimeout(() => {
          if (th.status !== 'running') return
          const reply = msg({ id: newId('m'), projectId: th.projectId, threadId: th.id, role: 'thread', content: '', createdAt: new Date().toISOString() })
          this.addMessage(reply)
          this.stream(reply, t('This is a sample reply in demo mode. With your Mac connected, the agent would carry on with your message now.'), () => {
            if (th.status === 'running') this.touchThread(th, { status: 'done', stepText: null })
          })
        }, 1200)
        return null
      }
      case 'threads.stop': {
        const th = this.thread(s(0))
        this.touchThread(th, { status: 'stopped', stepText: null })
        return null
      }
      case 'threads.resume': {
        const th = this.thread(s(0))
        this.assertUnlocked(th.projectId)
        this.resume(th)
        return null
      }
      case 'threads.interruptedNotice': {
        const threads = w.interrupted
          .map((id) => this.thread(id))
          .filter((th) => th.status === 'stopped')
          .map((th) => ({ threadId: th.id, projectId: th.projectId, projectName: w.projects.find((p) => p.id === th.projectId)?.name ?? '', title: th.title }))
        return threads.length ? { at: ago(60 * 27), threads } : null
      }
      case 'threads.resumeInterrupted': {
        const list = w.interrupted.map((id) => this.thread(id)).filter((th) => th.status === 'stopped')
        for (const th of list) this.resume(th)
        return { resumed: list.length, failed: [] }
      }
      case 'threads.dismissInterrupted': {
        const only = a[0] as string[] | undefined
        const gone = w.interrupted.filter((id) => !only || only.includes(id)).map((id) => this.thread(id))
        w.interrupted = w.interrupted.filter((id) => !gone.some((th) => th.id === id))
        for (const th of gone) this.touchThread(th, {})
        return null
      }
      case 'threads.markRead': {
        const th = this.thread(s(0))
        if (th.unread) this.touchThread(th, { unread: false })
        return null
      }
      case 'threads.deletePreview': {
        const th = this.thread(s(0))
        this.assertUnlocked(th.projectId)
        return { running: th.status === 'running' || th.status === 'queued', unappliedFiles: th.status === 'review' ? 7 : 0 }
      }
      case 'threads.delete': {
        const th = this.thread(s(0))
        this.assertUnlocked(th.projectId)
        w.threads = w.threads.filter((x) => x.id !== th.id)
        w.messages = w.messages.filter((m) => m.threadId !== th.id && m.meta.threadId !== th.id)
        w.decisions = w.decisions.filter((d) => d.threadId !== th.id)
        this.emit({ type: 'thread.updated', projectId: th.projectId, threadId: th.id })
        this.emit({ type: 'chat.changed', projectId: th.projectId })
        return { trashedFolder: null }
      }
      case 'runa.overview':
        return { ...this.runa, log: [...this.runa.log], busy: [...this.runa.busy], mandates: this.runa.mandates.map((m) => ({ ...m })) }
      case 'runa.brief':
        return {
          goal: this.goals.get(s(0)) ?? null,
          milestones: this.goals.has(s(0)) ? { done: 2, total: 5 } : { done: 0, total: 0 },
          decided: null,
          mandate: this.runa.mandates.find((m) => m.projectId === s(0)) ?? null,
          heads: { builds: 'claude-code', checks: 'codex' },
        }
      case 'runa.ask': {
        const projectId = s(0)
        this.assertUnlocked(projectId)
        this.runaLooks(projectId, () => {
          const goal = this.goals.get(projectId)
          const meta: RunaMessageMeta = {
            verdict: 'back', headline: t('Almost. Two things are missing.'), text: '',
            objections: [
              { text: t('The empty state has no way out.'), evidence: t('Checked on the start page') },
              { text: t('Nobody has tested it without a network yet.'), evidence: t('No test run in the last thread') },
            ],
            toCoordinator: t('Please add both.'), handedOver: false, goalProposal: goal ? '' : t('Everything works on the phone without explanation.'),
            role: this.runa.mandates.find((m) => m.projectId === projectId)?.role ?? null, harness: 'codex', called: true,
          }
          this.addMessage(msg({ id: newId('m'), projectId, role: 'coordinator', content: meta.headline, meta: { runa: meta }, createdAt: new Date().toISOString() }))
          this.emit({ type: 'chat.changed', projectId })
          this.runaLog(projectId, 'back', meta.headline)
        })
        return null
      }
      case 'runa.tell':
        this.runaLog(null, 'question', s(0))
        this.runaLooks('*', () => this.runaLog(null, 'answer', t('I am only here as an example.\nOnce your Mac is connected, I look after your real projects.')))
        return null
      case 'runa.stop':
        this.runa.busy = this.runa.busy.filter((x) => x !== s(0))
        this.emit({ type: 'runa.updated', projectId: s(0) })
        return null
      case 'runa.handOver':
      case 'runa.acceptGoal': {
        const m = w.messages.find((x) => x.id === s(0))
        const meta = m?.meta.runa as RunaMessageMeta | undefined
        if (!m || !meta) throw new RemoteCallError(t('Message not found'), 400)
        if (channel === 'runa.acceptGoal') this.goals.set(m.projectId, meta.goalProposal)
        m.meta = { ...m.meta, runa: channel === 'runa.handOver' ? { ...meta, handedOver: true } : { ...meta, goalSaved: true } }
        this.emit({ type: 'chat.changed', projectId: m.projectId })
        return null
      }
      case 'runa.mandate.save': {
        const input = a[0] as RunaMandateInput
        this.assertUnlocked(input.projectId)
        const old = this.runa.mandates.find((m) => m.projectId === input.projectId)
        const m = runaMandate({ ...old, ...input, met: [], status: 'active', note: '', round: 0 })
        this.runa.mandates = old ? this.runa.mandates.map((x) => (x === old ? m : x)) : [...this.runa.mandates, m]
        this.goals.set(m.projectId, m.goal)
        this.emit({ type: 'runa.updated', projectId: m.projectId })
        return m
      }
      case 'runa.mandate.setActive': {
        const m = this.mandate(s(0))
        m.status = a[1] === true ? 'active' : 'paused'
        this.emit({ type: 'runa.updated', projectId: m.projectId })
        return { ...m }
      }
      case 'runa.mandate.end':
        this.runa.mandates = this.runa.mandates.filter((m) => m.projectId !== s(0))
        this.emit({ type: 'runa.updated', projectId: s(0) })
        return null
      case 'runa.settings.save':
        Object.assign(this.runa.settings, a[0])
        this.emit({ type: 'runa.updated', projectId: null })
        return { ...this.runa.settings }
      case 'decisions.list':
        return w.decisions.filter((d) => d.projectId === s(0))
      case 'decisions.answer': {
        const d = w.decisions.find((x) => x.id === s(0))
        if (!d) throw new RemoteCallError(t('Decision not found'), 400)
        if (d.status !== 'open') throw new RemoteCallError(t('The decision has already been made.'), 400)
        d.status = 'answered'
        d.answer = s(1)
        this.emit({ type: 'decision.updated', projectId: d.projectId, threadId: d.threadId, decisionId: d.id })
        const label = d.options.find((o) => o.id === d.answer)?.label ?? d.answer
        this.addMessage(msg({ id: newId('m'), projectId: d.projectId, role: 'coordinator', content: t('Accepted: {label}. I’ll pass it on to the thread.', { label }), createdAt: new Date().toISOString() }))
        if (d.threadId) {
          const th = w.threads.find((x) => x.id === d.threadId)
          if (th && th.status === 'needs_you') this.touchThread(th, { status: 'running', stepText: t('continuing') })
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
        if (!target?.leitstandRunning) throw new RemoteCallError(t('Alraune is not running on the target device.'), 400)
        this.assertUnlocked(projectId)
        const phases = [t('Saving working state'), t('Packing worktrees'), t('Transferring'), t('Opening on the target device')]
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
        const th = this.thread(s(0))
        const next = { model: (a[1] as string | null) ?? null, effort: (a[2] as string | null) ?? null }
        if (a[3] && a[3] !== th.harness) this.noted.set(th.id, next)
        else this.touchThread(th, next)
        return th
      }
      case 'accounts.thread':
        return { 'claude-code': { accountId: this.accounts.get(s(0)) ?? 'main', source: 'thread' } }
      case 'accounts.setThread':
        this.accounts.set(s(0), s(2))
        return null
      case 'accounts.project':
        return this.projectAccounts.get(s(0)) ?? {}
      case 'accounts.setProject': {
        const pins = { ...this.projectAccounts.get(s(0)) }
        if (a[2] === null) delete pins[a[1] as HarnessId]
        else pins[a[1] as HarnessId] = s(2)
        this.projectAccounts.set(s(0), pins)
        this.emit({ type: 'project.updated', projectId: s(0) })
        return null
      }
      case 'coordinator.effective': {
        const own = this.coordinators.get(s(0))
        return { ...(own ?? { harness: 'claude-code', model: null, effort: null }), inherited: !own }
      }
      case 'coordinator.set':
        this.coordinators.set(s(0), a[1] as CoordinatorChoice)
        this.emit({ type: 'project.updated', projectId: s(0) })
        return w.projects.find((p) => p.id === s(0))
      case 'threads.moveTargets': {
        const th = this.thread(s(0))
        return w.projects
          .filter((p) => p.id !== th.projectId)
          .map((p) => ({ projectId: p.id, name: p.name, color: p.color, blocked: p.lockedByDevice ? t('running on {device}', { device: p.lockedByDevice }) : null, mode: 'copy', note: null }))
      }
      case 'threads.move': {
        const th = this.thread(s(0))
        const from = th.projectId
        th.projectId = s(1)
        for (const m of w.messages) if (m.threadId === th.id) m.projectId = s(1)
        this.emit({ type: 'thread.updated', projectId: from, threadId: th.id })
        this.touchThread(th, {})
        return { thread: th, mode: 'copy', notes: [] }
      }
      case 'hub.artifacts.versions': {
        const art = w.artifacts.find((x) => x.id === s(0))
        if (!art) throw new RemoteCallError(t('Artifact not found'), 400)
        return Array.from({ length: art.version }, (_, i) => ({
          id: `${art.id}-v${art.version - i}`,
          artifactId: art.id,
          version: art.version - i,
          note: i === 0 ? t('Current state') : null,
          summary: i === 0 ? t('Added dark mode') : i === 1 ? t('Reworked devices page') : t('First draft'),
          author: 'Claude Code',
          createdAt: ago(10 + i * 90),
        }))
      }
      case 'hub.artifacts.comments':
        return this.comments.filter((x) => x.artifactId === s(0))
      case 'hub.artifacts.comment': {
        const art = w.artifacts.find((x) => x.id === s(0))
        if (!art) throw new RemoteCallError(t('Artifact not found'), 400)
        const c = {
          id: newId('c'), artifactId: art.id, version: art.version, body: s(1), deliveredTo: art.threadId ? ('thread' as const) : ('chat' as const),
          threadId: art.threadId, error: null, createdAt: new Date().toISOString(), resolvedAt: null, resolution: null, parentId: null,
          author: 'user' as const, draft: false,
        }
        this.comments.push(c)
        if (art.threadId) this.addMessage(msg({ id: newId('m'), projectId: art.projectId, threadId: art.threadId, role: 'user', content: t('Comment on “{title}”: {body}', { title: art.title, body: c.body }), createdAt: c.createdAt }))
        return c
      }
      case 'remote.artifact.options':
        return {
          formats: [],
          link: { blocked: t('Not available in demo mode.'), external: false, days: 7, live: false },
        }
      case 'remote.artifact.link':
        throw new RemoteCallError(t('Not available in demo mode.'), 400)
      case 'hub.artifacts.thumbnail':
      case 'files.thumbnail':
        return null
      case 'hub.connectors.list':
        return this.connectors
      case 'hub.connectors.setEnabled': {
        const c = this.connectors.find((x) => x.id === s(0))
        if (!c) throw new RemoteCallError(t('Connector not found'), 400)
        c.enabled = a[1] === true
        return c
      }
      case 'hub.skills.list':
        return this.skills
      case 'hub.skills.setEnabled': {
        const k = this.skills.find((x) => x.name === s(0))
        if (!k) throw new RemoteCallError(t('Skill not found'), 400)
        k.enabled = a[1] === true
        return k
      }
      case 'hub.plugins.list':
        return this.plugins
      case 'hub.plugins.setEnabled': {
        const pl = this.plugins.find((x) => x.id === s(0))
        if (!pl) throw new RemoteCallError(t('Plugin not found'), 400)
        pl.enabled = a[1] === true
        return pl
      }
      case 'routing.rules':
        return demoRules()
      case 'quota.list':
        return demoQuota()
      case 'permissions.global.get':
        return { level: 'workspace', sensitive: { outsideWrite: false, sudo: false, publish: false, credentials: false, system: false, remote: true }, updatedAt: ago(60 * 24) }
      case 'remote.sim.state':
        return { available: false, missing: null, session: null, opening: null, error: null, devices: [] }
      case 'attachments.dataStart':
        return { id: newId('up') }
      case 'attachments.dataAppend':
        return true
      case 'attachments.dataAbort':
        return null
      case 'attachments.dataFinish':
        return { source: s(0), name: 'foto.jpg', path: `/Users/demo/Library/Application Support/Alraune/attachments/${s(0)}.jpg` }
    }
    throw new RemoteCallError(t('Unknown channel: {channel}', { channel: String(channel) }), 400)
  }

  async poll(after: number, wait: number, opts?: PollOptions): Promise<EventsResponse> {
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
