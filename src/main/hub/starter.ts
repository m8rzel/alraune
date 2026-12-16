// Hintergrunddienst der geplanten Aufgaben: Takt alle 30 s, verpasste Läufe einmal nachholen.
import { registerStarter } from '../services/startup'
import { startScheduler } from './scheduler'

registerStarter('hub-scheduler', () => startScheduler())
