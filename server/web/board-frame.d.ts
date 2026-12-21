// Typen für board-frame.js (Web-Ansicht bleibt reines JavaScript; Tests und tsc brauchen die Signaturen)
export const BOARD_SANDBOX: string
export function boardFrame(doc: Document, html: string, title: string): HTMLIFrameElement
export const SCRIPT_SANDBOX: string
export const SCRIPT_FRAME_SRC: string
export function scriptFrame(doc: Document, html: string, title: string): HTMLIFrameElement
