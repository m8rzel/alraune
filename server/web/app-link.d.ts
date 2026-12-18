// Typen für app-link.js (Web-Ansicht in reinem JavaScript; Tests und tsc brauchen die Signatur)
export const APP_SCHEME: string
export function appLink(loc: { protocol: string; host: string; pathname: string; hash: string }): string
