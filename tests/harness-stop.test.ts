// spawnJsonlRun: a stop intended by Leitstand is not an error (no "exited with code 130" in the thread).
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { HarnessEvent } from '../src/main/harness/types'
import { spawnJsonlRun } from '../src/main/harness/util'

// Small process that, like a CLI, exits with code 130 on SIGINT and otherwise runs forever
const SCRIPT = `process.on('SIGINT', () => process.exit(130)); console.log(JSON.stringify({ t: 'start' })); setInterval(() => {}, 1000)`

async function collect(stopFirst: boolean): Promise<HarnessEvent[]> {
  const run = spawnJsonlRun({
    label: 'Probe',
    cmd: process.execPath,
    args: ['-e', SCRIPT],
    cwd: tmpdir(),
    env: { ELECTRON_RUN_AS_NODE: '1' },
    onJson: (o) => (o.t === 'start' ? [{ type: 'text', text: 'läuft' }] : [])
  })
  const out: HarnessEvent[] = []
  const it = run.events[Symbol.asyncIterator]()
  // first wait until the process is really running
  out.push((await it.next()).value as HarnessEvent)
  if (stopFirst) await run.stop()
  else process.kill(run.pid!, 'SIGINT') // abort from outside, not by Leitstand
  for (;;) {
    const r = await it.next()
    if (r.done) break
    out.push(r.value)
  }
  return out
}

describe('spawnJsonlRun stop', () => {
  it('stop by Leitstand: no error via the exit code', async () => {
    const evs = await collect(true)
    expect(evs.filter((e) => e.type === 'error')).toEqual([])
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 130 })
  })
  it('abort from outside stays an error', async () => {
    const evs = await collect(false)
    expect(evs.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual(['Probe beendet mit Code 130'])
  })
})
