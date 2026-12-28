// Chrome tabs agents no longer need are closed; tabs in use, being waited on or being looked at stay.
import { describe, expect, it } from 'vitest'
import { closeUnneededTabs, ownerOfThread, REST_MS, WAITING_MS, whileUsingTab, type TabOwner } from '../src/main/browser/tab-cleanup'

let n = 0
async function setup(owner: TabOwner) {
  const key = `k${++n}`
  const s = { owner, view: false, open: true }
  await whileUsingTab(key, () => {})
  const run = (afterMs: number, inView = async () => s.view) =>
    closeUnneededTabs({ keys: () => (s.open ? [key] : []), owner: () => s.owner, inView, close: () => (s.open = false), now: () => Date.now() + afterMs })
  return { key, s, run }
}

describe('Tab cleanup', () => {
  it('maps the thread status', () => {
    expect([null, 'done', 'running', 'needs_you', 'review', 'stopped', 'failed', 'reminder'].map((x) => ownerOfThread(x as any))).toEqual([
      'gone', 'gone', 'working', 'waiting', 'resting', 'resting', 'resting', 'resting'
    ])
  })

  it('closes right away once the thread is resolved or deleted', async () => {
    const t = await setup('gone')
    expect(await t.run(0)).toEqual([t.key])
  })

  it('keeps the tab of a working thread', async () => {
    const t = await setup('working')
    expect(await t.run(10 * WAITING_MS)).toEqual([])
  })

  it('closes after a rest, later if the thread waits for the user', async () => {
    const a = await setup('resting')
    expect(await a.run(REST_MS - 5_000)).toEqual([])
    expect(await a.run(REST_MS)).toEqual([a.key])
    const b = await setup('waiting')
    expect(await b.run(REST_MS)).toEqual([])
    expect(await b.run(WAITING_MS)).toEqual([b.key])
  })

  it('leaves the tab the user is looking at', async () => {
    const t = await setup('gone')
    t.s.view = true
    expect(await t.run(0)).toEqual([])
    t.s.view = false
    expect(await t.run(0)).toEqual([t.key])
  })

  it('does not close while a tool is running or if the agent continues meanwhile', async () => {
    const t = await setup('resting')
    let done = () => {}
    const tool = whileUsingTab(t.key, () => new Promise<void>((r) => (done = r)))
    expect(await t.run(WAITING_MS)).toEqual([])
    done()
    await tool
    expect(await t.run(REST_MS, async () => ((t.s.owner = 'working'), false))).toEqual([])
    expect(t.s.open).toBe(true)
  })
})
