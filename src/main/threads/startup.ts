// Start des Thread-Moduls: abgestürzte Läufe aufräumen, Hooks setzen, Harness-Erkennung im Hintergrund,
// (Anhalten beim Beenden: installQuitHook in index.ts)
import { refreshHarnesses } from '../harness/registry'
import { registerStarter } from '../services/startup'
import { initThreadManager, recoverCrashedThreads } from './manager'

registerStarter('threads', () => {
  initThreadManager()
  const n = recoverCrashedThreads()
  if (n) console.log(`[threads] ${n} unterbrochene Threads auf „Gestoppt“ gesetzt`)
  // Nicht blockieren: Erkennung ruft CLIs auf
  void refreshHarnesses().catch((err) => console.error('[harness] Erkennung fehlgeschlagen:', err))

})
