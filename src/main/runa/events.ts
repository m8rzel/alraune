// Runa needs the user (or has reached the goal): threads/notify.ts turns it into a notification.
import { internal } from '../bus'

export interface RunaAttention {
  projectId: string
  text: string
  reached: boolean
}
export const emitRunaAttention = (a: RunaAttention): void => void internal.emit('runa.attention', a)
export const onRunaAttention = (fn: (a: RunaAttention) => void): void => void internal.on('runa.attention', fn)
