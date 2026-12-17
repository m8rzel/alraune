// Hinweis nach Neustart: Threads, die beim Beenden (oder Absturz) von Leitstand liefen und jetzt „Gestoppt“ sind.
// Wird in LeitstandApi (src/shared/ipc.ts) eingemischt.

export interface InterruptedThread {
  threadId: string
  projectId: string
  projectName: string
  title: string
}

export interface InterruptedNotice {
  /** Zeitpunkt des Starts, bei dem die Threads als angehalten erkannt wurden. */
  at: string
  /** Nur Threads, die noch „Gestoppt“ sind (fortgesetzte fallen heraus). */
  threads: InterruptedThread[]
}

export interface InterruptedApi {
  /** null = nichts anzuzeigen (keine angehaltenen Threads oder schon gesehen). */
  'threads.interruptedNotice': () => InterruptedNotice | null
  /** Hinweis als gesehen markieren (erscheint dann nicht wieder); mit threadIds nur diese Threads (einzeln angesehen). */
  'threads.dismissInterrupted': (threadIds?: string[]) => void
  /** Alle (oder die genannten) angehaltenen Threads fortsetzen; der Hinweis ist danach erledigt. */
  'threads.resumeInterrupted': (threadIds?: string[]) => { resumed: number; failed: { threadId: string; message: string }[] }
}
