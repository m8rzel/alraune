// Background service of the device handoff: peer server + device list (every 60 s).
import { registerStarter } from '../services/startup'
import { startHandoffServices } from './service'

registerStarter('handoff', () => startHandoffServices())
