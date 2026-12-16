// Startet Hintergrunddienste (MCP-Server, Mitteilungen, Geräteerkennung …).
// Jedes Modul trägt hier seinen Start ein. Fehler eines Dienstes dürfen die App nicht blockieren.
type Starter = { name: string; start: () => Promise<void> | void }
const starters: Starter[] = []

export function registerStarter(name: string, start: Starter['start']): void {
  starters.push({ name, start })
}

export async function startServices(): Promise<void> {
  await import('./starters')
  for (const s of starters) {
    try {
      await s.start()
    } catch (err) {
      console.error(`[start] ${s.name} fehlgeschlagen:`, err)
    }
  }
}
