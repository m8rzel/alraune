// Types for board-frame.js (the web view stays plain JavaScript; tests and tsc need the signatures)
export const BOARD_SANDBOX: string
export function boardFrame(doc: Document, html: string, title: string): HTMLIFrameElement
export const SCRIPT_SANDBOX: string
export const SCRIPT_FRAME_SRC: string
export function withPlayLinks(html: string): string
export function scriptFrame(doc: Document, html: string, title: string, extra?: { files?: Record<string, { t: string; d: string }>; path?: string; play?: boolean }): HTMLIFrameElement
