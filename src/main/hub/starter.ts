// Hintergrunddienst der geplanten Aufgaben: Takt alle 30 s, verpasste Läufe einmal nachholen.
import { registerStarter } from '../services/startup'
import { refreshExpiringTokens } from './connector-oauth'
import { checkMarketplacesInBackground } from './plugins'
import { startScheduler } from './scheduler'

registerStarter('hub-scheduler', () => startScheduler())

// OAuth-Connectors: Zugriffstoken vor Ablauf auffrischen (Takt 60 s, Puffer 5 min)
registerStarter('hub-connector-oauth', () => {
  const tick = () => void refreshExpiringTokens().catch(() => undefined)
  tick()
  setInterval(tick, 60_000).unref?.()
})

// Marktplätze mit https-Quelle: still auf Änderungen prüfen (1 min nach Start, dann alle 6 h). Übernommen wird nur auf Klick.
registerStarter('hub-marketplace-check', () => {
  if (process.env.LEITSTAND_TEST === '1' && process.env.LEITSTAND_MARKET_CHECK !== '1') return
  const tick = () => void checkMarketplacesInBackground().catch(() => undefined)
  setTimeout(tick, 60_000).unref?.()
  setInterval(tick, 6 * 60 * 60_000).unref?.()
})
