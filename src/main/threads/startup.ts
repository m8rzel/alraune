// Startup of the thread module: clean up crashed runs, set hooks, harness detection in the background,
// (pausing on quit: installQuitHook in index.ts)
import { powerMonitor } from 'electron'
import { refreshHarnesses } from '../harness/registry'
import { registerStarter } from '../services/startup'
import { resumeCoordinatorTurns } from '../coordinator/coordinator'
import { getMcpEndpoint } from '../mcp/endpoint'
import { autoResumeInterrupted, collectInterruptedAtStartup, resumeTiming } from './interrupted'
import { initThreadManager, noteSleep, noteWake, settleDirectThreads } from './manager'

/** Continue what the last app process left unfinished, once the tools (MCP server, a later starter) are reachable. */
async function continueInterrupted(): Promise<void> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
  await sleep(resumeTiming.startMs)
  for (let i = 0; i < 60; i++) {
    try {
      getMcpEndpoint({ projectId: '', role: 'coordinator' })
      break
    } catch {
      await sleep(500)
    }
  }
  resumeCoordinatorTurns()
  const n = await autoResumeInterrupted()
  if (n) console.log(`[threads] ${n} interrupted threads continued`)
}

registerStarter('threads', () => {
  initThreadManager()
  // Pause crash leftovers and remember them together with the threads running at quit as a notice
  const n = collectInterruptedAtStartup()
  if (n) console.log(`[threads] ${n} interrupted threads set to "stopped"`)
  settleDirectThreads()
  void continueInterrupted().catch((err) => console.error('[threads] Interrupted threads not continued:', err))
  // Lid closed and opened again: threads that lost their connection continue by themselves (reconnect.ts)
  powerMonitor.on('suspend', noteSleep)
  powerMonitor.on('resume', noteWake)
  // Don't block: detection calls CLIs
  void refreshHarnesses().catch((err) => console.error('[harness] Detection failed:', err))

})
