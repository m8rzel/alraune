// Note after restart: threads that were running when Leitstand quit (or crashed) and are now "Stopped".
// Mixed into LeitstandApi (src/shared/ipc.ts).

export interface InterruptedThread {
  threadId: string
  projectId: string
  projectName: string
  title: string
}

export interface InterruptedNotice {
  /** Time of the start at which the threads were detected as halted. */
  at: string
  /** Only threads that are still "Stopped" (resumed ones drop out). */
  threads: InterruptedThread[]
}

export interface InterruptedApi {
  /** null = nothing to show (no halted threads or already seen). */
  'threads.interruptedNotice': () => InterruptedNotice | null
  /** Mark the note as seen (it then does not appear again); with threadIds only these threads (viewed individually). */
  'threads.dismissInterrupted': (threadIds?: string[]) => void
  /** Resume all (or the named) halted threads; the note is done afterwards. */
  'threads.resumeInterrupted': (threadIds?: string[]) => { resumed: number; failed: { threadId: string; message: string }[] }
}
