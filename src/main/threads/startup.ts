// Startup of the thread module: clean up crashed runs, set hooks, harness detection in the background,
// (pausing on quit: installQuitHook in index.ts)
import { powerMonitor } from 'electron'
import { refreshHarnesses } from '../harness/registry'
import { registerStarter } from '../services/startup'
import { collectInterruptedAtStartup } from './interrupted'
import { initThreadManager, noteSleep, noteWake, settleDirectThreads } from './manager'

registerStarter('threads', () => {
  initThreadManager()
  // Pause crash leftovers and remember them together with the threads running at quit as a notice
  const n = collectInterruptedAtStartup()
  if (n) console.log(`[threads] ${n} interrupted threads set to "stopped"`)
  settleDirectThreads()
  // Lid closed and opened again: threads that lost their connection continue by themselves (reconnect.ts)
  powerMonitor.on('suspend', noteSleep)
  powerMonitor.on('resume', noteWake)
  // Don't block: detection calls CLIs
  void refreshHarnesses().catch((err) => console.error('[harness] Detection failed:', err))

})
