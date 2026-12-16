// Hintergrunddienst des Gerätewechsels: Peer-Server + Geräteliste (alle 60 s).
import { registerStarter } from '../services/startup'
import { startHandoffServices } from './service'

registerStarter('handoff', () => startHandoffServices())
