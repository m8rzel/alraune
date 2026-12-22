// The app's operating system, synchronously from the preload. Without a bridge (tests under Node) macOS applies.
export function platformOf(): string {
  const bridge = (globalThis as { leitstand?: { platform?: string } }).leitstand
  return bridge?.platform || 'darwin'
}

/** macOS: ⌘ and traffic lights; Windows/Linux: Ctrl and the system's window frame. */
export const IS_MAC = platformOf() === 'darwin'
