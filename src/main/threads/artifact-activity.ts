// Remembers when a thread last created or changed an artifact or design. A run that delivered its result
// as an artifact afterwards no longer shows automatically found result files (intermediate states,
// check screenshots, helper pages) – only what the harness explicitly attaches with result_attach.
const lastArtifactAt = new Map<string, number>()

export function noteArtifactWork(threadId: string, at = Date.now()): void {
  lastArtifactAt.set(threadId, at)
}

/** Has the thread created or changed an artifact or design since `since` (ms)? */
export function hadArtifactWorkSince(threadId: string, since: number): boolean {
  return (lastArtifactAt.get(threadId) ?? 0) >= since
}
