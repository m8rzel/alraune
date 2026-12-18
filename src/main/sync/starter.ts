// Abgleich im Hintergrund starten (bei „Nur lokal“ tut start() nichts: kein Netz, kein Schlüssel-Zugriff)
import { registerStarter } from '../services/startup'
import { syncEngine } from './ipc'

registerStarter('sync', () => syncEngine()?.start())
