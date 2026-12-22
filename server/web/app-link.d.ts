// Types for app-link.js (web view in plain JavaScript; tests and tsc need the signature)
export const APP_SCHEME: string
export function appLink(loc: { protocol: string; host: string; pathname: string; hash: string }): string
