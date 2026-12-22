// Starts background services (MCP servers, notifications, device discovery …).
// Each module registers its start here. A failing service must not block the app.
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
      console.error(`[start] ${s.name} failed:`, err)
    }
  }
}
