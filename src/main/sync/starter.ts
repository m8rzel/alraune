// Start syncing in the background (with "Local only", start() does nothing: no network, no key access)
import { registerStarter } from '../services/startup'
import { syncEngine } from './ipc'

registerStarter('sync', () => syncEngine()?.start())
