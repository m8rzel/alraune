// Betriebssystem der App, synchron aus dem Preload. Ohne Brücke (Tests unter Node) gilt macOS.
export function platformOf(): string {
  const bridge = (globalThis as { leitstand?: { platform?: string } }).leitstand
  return bridge?.platform || 'darwin'
}

/** macOS: ⌘ und Ampel; Windows/Linux: Strg und Fensterrahmen des Systems. */
export const IS_MAC = platformOf() === 'darwin'
