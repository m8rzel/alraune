// "Open in Alraune": address of the link page as an app link. Format as in src/main/app-link.ts (parseAppLink):
// alraune://link/<https|http>/<server>[/path]/l/<id>#<key> – the key stays in the fragment.
export const APP_SCHEME = 'alraune'

/** @param {{ protocol: string, host: string, pathname: string, hash: string }} loc */
export function appLink(loc) {
  return `${APP_SCHEME}://link/${loc.protocol.replace(':', '')}/${loc.host}${loc.pathname}${loc.hash}`
}
