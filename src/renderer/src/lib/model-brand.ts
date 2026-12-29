// Mark in front of a model name: the initials of the agent that runs it. Only models that come through a service with a
// symbol of its own ("openrouter/…", "ollama/…") show that instead.

const SERVICES = new Set(['openrouter', 'ollama'])

/** Service ID (key in BRAND_ICONS) or harness ID (initials); null without both. */
export function modelBrandId(model: string, harness?: string | null): string | null {
  const [prefix, rest] = model.toLowerCase().trim().split('/')
  return rest !== undefined && SERVICES.has(prefix) ? prefix : (harness ?? null)
}
