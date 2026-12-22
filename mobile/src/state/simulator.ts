// iPhone simulator of a thread on the Mac: state and events.
import { useMacData } from './data'

export const useSimulator = (mac: string | undefined, threadId: string) =>
  useMacData(
    mac,
    `simulator:${threadId}`,
    (tr) => tr.call('remote.sim.state', threadId),
    (e) => e.type === 'sim.updated' && (e.threadId === threadId || !!e.devices)
  )
