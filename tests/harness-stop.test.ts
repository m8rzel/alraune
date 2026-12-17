// spawnJsonlRun: ein vom Leitstand gewollter Stopp ist kein Fehler (kein „beendet mit Code 130“ im Thread).
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'
import type { HarnessEvent } from '../src/main/harness/types'
import { spawnJsonlRun } from '../src/main/harness/util'

// Kleiner Prozess, der wie eine CLI auf SIGINT mit Code 130 endet und sonst endlos läuft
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
  // erst warten, bis der Prozess wirklich läuft
  out.push((await it.next()).value as HarnessEvent)
  if (stopFirst) await run.stop()
  else process.kill(run.pid!, 'SIGINT') // Abbruch von außen, nicht durch Leitstand
  for (;;) {
    const r = await it.next()
    if (r.done) break
    out.push(r.value)
  }
  return out
}

describe('spawnJsonlRun Stopp', () => {
  it('Stopp durch Leitstand: kein Fehler über den Exit-Code', async () => {
    const evs = await collect(true)
    expect(evs.filter((e) => e.type === 'error')).toEqual([])
    expect(evs.at(-1)).toEqual({ type: 'exit', code: 130 })
  })
  it('Abbruch von außen bleibt ein Fehler', async () => {
    const evs = await collect(false)
    expect(evs.filter((e) => e.type === 'error').map((e) => (e as { message: string }).message)).toEqual(['Probe beendet mit Code 130'])
  })
})
