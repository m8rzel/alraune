import { registerStarter } from '../services/startup'
import { startRuna } from './service'

registerStarter('runa', () => startRuna())
