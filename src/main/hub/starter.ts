// Hintergrunddienst der geplanten Aufgaben: Takt alle 30 s, verpasste Läufe einmal nachholen.
import { registerStarter } from '../services/startup'
import { refreshExpiringTokens } from './connector-oauth'
import { startScheduler } from './scheduler'

registerStarter('hub-scheduler', () => startScheduler())

// OAuth-Connectors: Zugriffstoken vor Ablauf auffrischen (Takt 60 s, Puffer 5 min)
registerStarter('hub-connector-oauth', () => {
  const tick = () => void refreshExpiringTokens().catch(() => undefined)
  tick()
  setInterval(tick, 60_000).unref?.()
})
