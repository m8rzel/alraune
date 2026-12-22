// Background service for scheduled tasks: tick every 30 s, catch up missed runs once.
import { registerStarter } from '../services/startup'
import { refreshExpiringTokens } from './connector-oauth'
import { checkMarketplacesInBackground } from './plugins'
import { startScheduler } from './scheduler'

registerStarter('hub-scheduler', () => startScheduler())

// OAuth connectors: refresh access tokens before expiry (tick 60 s, buffer 5 min)
registerStarter('hub-connector-oauth', () => {
  const tick = () => void refreshExpiringTokens().catch(() => undefined)
  tick()
  setInterval(tick, 60_000).unref?.()
})

// Marketplaces with an https source: silently check for changes (1 min after start, then every 6 h). Taking over only happens on click.
registerStarter('hub-marketplace-check', () => {
  if (process.env.LEITSTAND_TEST === '1' && process.env.LEITSTAND_MARKET_CHECK !== '1') return
  const tick = () => void checkMarketplacesInBackground().catch(() => undefined)
  setTimeout(tick, 60_000).unref?.()
  setInterval(tick, 6 * 60 * 60_000).unref?.()
})
