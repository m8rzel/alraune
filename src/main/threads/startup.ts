// Start des Thread-Moduls: abgestürzte Läufe aufräumen, Hooks setzen, Harness-Erkennung im Hintergrund,
// (Anhalten beim Beenden: installQuitHook in index.ts)
import { refreshHarnesses } from '../harness/registry'
import { registerStarter } from '../services/startup'
import { collectInterruptedAtStartup } from './interrupted'
import { initThreadManager } from './manager'

registerStarter('threads', () => {
  initThreadManager()
  // Absturz-Reste anhalten und zusammen mit den beim Beenden laufenden Threads als Hinweis merken
  const n = collectInterruptedAtStartup()
  if (n) console.log(`[threads] ${n} unterbrochene Threads auf „Gestoppt“ gesetzt`)
  // Nicht blockieren: Erkennung ruft CLIs auf
  void refreshHarnesses().catch((err) => console.error('[harness] Erkennung fehlgeschlagen:', err))

})
