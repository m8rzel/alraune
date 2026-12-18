// „In Alraune öffnen“: Adresse der Link-Seite als App-Link. Format wie src/main/app-link.ts (parseAppLink):
// alraune://link/<https|http>/<server>[/pfad]/l/<id>#<schlüssel> – der Schlüssel bleibt im Fragment.
export const APP_SCHEME = 'alraune'

/** @param {{ protocol: string, host: string, pathname: string, hash: string }} loc */
export function appLink(loc) {
  return `${APP_SCHEME}://link/${loc.protocol.replace(':', '')}/${loc.host}${loc.pathname}${loc.hash}`
}
