// Mini-Toast-Speicher ohne Bibliothek.
export interface ToastItem {
  id: number
  kind: 'info' | 'error' | 'success'
  text: string
  action?: { label: string; run: () => void }
}
type Sub = (items: ToastItem[]) => void
let items: ToastItem[] = []
const subs = new Set<Sub>()
let next = 1

function push(kind: ToastItem['kind'], text: string, action?: ToastItem['action']): void {
  // gleiche Meldung nicht stapeln
  if (items.some((t) => t.text === text)) return
  const id = next++
  items = [...items, { id, kind, text, action }]
  subs.forEach((s) => s(items))
  setTimeout(() => dismiss(id), kind === 'error' ? 5200 : action ? 6000 : 3200)
}

export function dismiss(id: number): void {
  items = items.filter((t) => t.id !== id)
  subs.forEach((s) => s(items))
}

export function subscribeToasts(s: Sub): () => void {
  subs.add(s)
  s(items)
  return () => subs.delete(s)
}

export const toast = {
  info: (t: string) => push('info', t),
  error: (t: string) => push('error', t),
  success: (t: string) => push('success', t),
  /** Meldung mit Aktion, z. B. „Rückgängig“. */
  withAction: (t: string, label: string, run: () => void) => push('info', t, { label, run })
}
