// Merkt sich, wann ein Thread zuletzt ein Artefakt oder Design angelegt bzw. geändert hat. Ein Lauf, der sein Ergebnis
// als Artefakt abgeliefert hat, zeigt danach keine automatisch gefundenen Ergebnis-Dateien mehr (Zwischenstände,
// Prüf-Screenshots, Hilfsseiten) – nur noch, was die Harness ausdrücklich mit result_attach anhängt.
const lastArtifactAt = new Map<string, number>()

export function noteArtifactWork(threadId: string, at = Date.now()): void {
  lastArtifactAt.set(threadId, at)
}

/** Hat der Thread seit `since` (ms) ein Artefakt oder Design angelegt oder geändert? */
export function hadArtifactWorkSince(threadId: string, since: number): boolean {
  return (lastArtifactAt.get(threadId) ?? 0) >= since
}
