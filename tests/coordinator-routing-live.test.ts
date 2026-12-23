// Real model as coordinator: does it start a new thread for an independent task while another one works, and does it put
// changes into the running thread? Runs only with LEITSTAND_LIVE=1 and LEITSTAND_ALLOW_REAL_HARNESS=1:
//   LEITSTAND_LIVE=1 LEITSTAND_ALLOW_REAL_HARNESS=1 npm test -- tests/coordinator-routing-live.test.ts
// The coordinator is the installed Claude Code CLI, its threads are stand-ins that keep "working". The last test runs a
// real thread and changes its task in the middle. Models: LEITSTAND_LIVE_COORDINATOR (sonnet), LEITSTAND_LIVE_MODEL (haiku).
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { getRepo, initContext } from '../src/main/context'
import { sendChat, waitForCoordinatorIdle } from '../src/main/coordinator/coordinator'
import { ClaudeCodeAdapter } from '../src/main/harness/claude-code'
import { refreshHarnesses, setAdapterForTests } from '../src/main/harness/registry'
import type { HarnessEvent, HarnessRun, HarnessRunInput } from '../src/main/harness/types'
import { AsyncQueue } from '../src/main/harness/util'
import { setMcpEndpointResolver } from '../src/main/mcp/endpoint'
import { startMcpServer, type RunningMcpServer } from '../src/main/mcp/server'
import { setProjectLevel } from '../src/main/permissions/store'
import { sendToThread, startThread, stopAllThreads, waitForThreadIdle } from '../src/main/threads/manager'

/** Coordinator runs are real; thread runs stay open and collect what is written into them. */
class CoordinatorOnlyAdapter extends ClaudeCodeAdapter {
  realThreads = false
  override start(input: HarnessRunInput): HarnessRun {
    if (input.role === 'coordinator' || this.realThreads) return super.start(input)
    const q = new AsyncQueue<HarnessEvent>()
    q.push({ type: 'session', sessionId: `stand-in-${input.threadId}` })
    q.push({ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' }, summary: 'npm test' })
    return {
      events: q,
      inject: () => true,
      stop: async () => {
        q.push({ type: 'exit', code: null })
        q.close()
      }
    }
  }
  override prewarm(): void {}
}

describe.skipIf(!process.env.LEITSTAND_LIVE || process.env.LEITSTAND_ALLOW_REAL_HARNESS !== '1')('Coordinator with a real model', () => {
  let srv: RunningMcpServer
  const adapter = new CoordinatorOnlyAdapter()
  beforeAll(async () => {
    initContext({ dataDir: mkdtempSync(join(tmpdir(), 'leitstand-routing-live-')), deviceName: 'test' })
    srv = await startMcpServer()
    setMcpEndpointResolver(srv.endpoint)
    setAdapterForTests('claude-code', adapter)
    await refreshHarnesses()
  }, 60_000)
  afterAll(async () => {
    await stopAllThreads()
    setAdapterForTests('claude-code', null)
    setMcpEndpointResolver(null)
    await srv.close()
  })

  function project() {
    const dir = mkdtempSync(join(tmpdir(), 'leitstand-routing-repo-'))
    execFileSync('git', ['init', '-q'], { cwd: dir })
    // A little real code: with an empty project the coordinator asks where the shop is instead of passing work on
    const page = (title: string, body: string) => `<!doctype html>\n<title>${title}</title>\n<link rel="stylesheet" href="style.css">\n<h1>${title}</h1>\n${body}\n`
    const files: Record<string, string> = {
      'README.md': '# Shop\nWeb shop: static pages plus a small Node server (node server.js).\n',
      'index.html': page('Shop', '<ul id="products"><li>Becher</li><li>Kanne</li></ul>\n<a href="login.html">Anmelden</a>'),
      'login.html': page('Anmelden', '<form method="post" action="/login"><input name="email"><input name="password" type="password"><button class="primary">Anmelden</button></form>'),
      'register.html': page('Registrieren', '<form method="post" action="/register"><input name="email"><input name="password" type="password"><input type="submit" value="Konto anlegen"></form>'),
      'style.css': 'body { font-family: sans-serif }\n.primary { background: blue; color: white }\n',
      'server.js': "const http = require('node:http')\nconst users = new Map()\nfunction login(email, password) {\n  const user = users.get(email)\n  if (user.password !== password) throw new Error('wrong password')\n  return user\n}\nhttp.createServer((req, res) => res.end('ok')).listen(3000)\nmodule.exports = { login }\n"
    }
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
    execFileSync('git', ['add', '.'], { cwd: dir })
    execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init'], { cwd: dir })
    const p = getRepo().createProject({ name: 'Shop', path: dir })
    return getRepo().updateProject(p.id, { coordinatorHarness: 'claude-code', coordinatorModel: process.env.LEITSTAND_LIVE_COORDINATOR || 'sonnet' })
  }

  /** A thread is working on the login page; the user then writes `text`. Returns new threads and messages to the running one. */
  async function route(text: string) {
    const p = project()
    const t = await startThread({ projectId: p.id, title: 'Login-Seite neu gestalten', prompt: 'Gestalte die Login-Seite neu: zwei Felder, ein blauer Knopf.', harness: 'claude-code', startedBy: 'coordinator' })
    sendChat(p.id, text)
    await waitForCoordinatorIdle(p.id, 150_000)
    const repo = getRepo()
    const started = repo.listThreads(p.id).filter((x) => x.id !== t.id).map((x) => x.title)
    const passedOn = repo.listMessages(p.id, t.id).filter((m) => m.role === 'coordinator' && m.kind === 'text').length - 1
    const answer = repo.listMessages(p.id, null).filter((m) => m.role === 'coordinator' && m.kind === 'text').at(-1)?.content
    console.log(`[routing] "${text}" → new: ${JSON.stringify(started)}, into the running thread: ${passedOn} · ${answer}`)
    return { started: started.length, passedOn }
  }

  it.each([
    ['unrelated', 'Schreib bitte noch eine Anleitung, wie man den Shop installiert.'],
    ['same area, own task', 'Prüf mal, ob die Passwörter beim Login sicher gespeichert werden, und schreib mir einen kurzen Bericht.'],
    ['same kind of work, other page', 'Gestalte bitte auch die Registrierungsseite neu.'],
    ['same page, own bug', 'Beim Login kommt bei falschem Passwort ein Fehler 500, bitte beheben.']
  ])('independent task, %s: new thread', async (_n, text) => {
    expect(await route(text)).toEqual({ started: 1, passedOn: 0 })
  }, 180_000)

  it.each([
    ['change', 'Mach den Knopf doch lieber grün.'],
    ['addition', 'Und auf der Login-Seite soll auch noch ein Link „Passwort vergessen“ rein.']
  ])('%s to the running task: same thread', async (_n, text) => {
    expect(await route(text)).toEqual({ started: 0, passedOn: 1 })
  }, 180_000)

  it('change and independent task in one message: split', async () => {
    expect(await route('Mach den Knopf grün, und bau außerdem eine Suche in den Shop ein.')).toEqual({ started: 1, passedOn: 1 })
  }, 180_000)

  it('a thread adjusts its running task to a message in the middle of the work', async () => {
    adapter.realThreads = true
    try {
      const p = project()
      setProjectLevel(p.id, 'free')
      const t = await startThread({
        projectId: p.id,
        title: 'Farben',
        prompt: 'Führe nacheinander vier einzelne Bash-Aufrufe aus, nie zusammengefasst und nie im Hintergrund: "sleep 6; echo rot > 1.txt", dann dasselbe mit 2.txt, 3.txt und 4.txt.',
        harness: 'claude-code',
        model: process.env.LEITSTAND_LIVE_MODEL || 'haiku',
        startedBy: 'user'
      })
      const first = join(t.worktreePath!, '1.txt')
      for (let i = 0; i < 900 && !existsSync(first); i++) await new Promise((r) => setTimeout(r, 100))
      const r = await sendToThread(t.id, 'Ab jetzt bitte blau statt rot. Fertige Dateien so lassen.')
      await waitForThreadIdle(t.id)
      const files = [1, 2, 3, 4].map((n) => (existsSync(join(t.worktreePath!, `${n}.txt`)) ? readFileSync(join(t.worktreePath!, `${n}.txt`), 'utf8').trim() : null))
      console.log(`[mid-run] delivery ${r.delivery}, files ${JSON.stringify(files)}`)
      expect(r.delivery).toBe('step')
      expect(files[0]).toBe('rot')
      expect(files[3]).toBe('blau')
      expect(files).not.toContain(null)
    } finally {
      adapter.realThreads = false
    }
  }, 240_000)
})
