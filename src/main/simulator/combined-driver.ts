// One driver for the service out of the drivers of the platforms; the device id decides.
import { simPlatform, type SimPlatform, type SimSetupAndroid, type SimSetupIos } from '@shared/api/simulator'
import { SimError, type DeviceDriver, type DriverDevice, type PlatformDriver, type SimulatorDriver } from './driver'

const NO_IOS: SimSetupIos = { supported: false, xcode: false, runtime: false, helper: false, helperVersion: null }

export function combineDrivers(drivers: { ios: PlatformDriver<SimSetupIos> | null; android: PlatformDriver<SimSetupAndroid> }): SimulatorDriver {
  const { ios, android } = drivers
  const of = (udid: string): DeviceDriver => {
    const d = drivers[simPlatform(udid)]
    if (!d) throw new SimError('Unknown device')
    return d
  }
  return {
    async setup() {
      const [i, a] = await Promise.all([ios?.setup() ?? NO_IOS, android.setup()])
      return { ios: i, android: a }
    },
    async list() {
      const unread: SimPlatform[] = []
      let reason: unknown
      const read = (platform: SimPlatform, d: PlatformDriver<unknown> | null): Promise<DriverDevice[]> =>
        d
          ? d.list().catch((err: unknown) => {
              unread.push(platform)
              reason ??= err
              return []
            })
          : Promise.resolve([])
      const devices = (await Promise.all([read('ios', ios), read('android', android)])).flat()
      const runs = android.liveRuns?.() ?? []
      if (!devices.length && !runs.length && reason) throw reason
      return { devices, unread, runs }
    },
    bootId: (u) => of(u).bootId(u),
    boot: (u) => of(u).boot(u),
    ready: (u) => of(u).ready(u),
    shutdown: (u, boot) => of(u).shutdown(u, boot),
    shutdownDetached(runs) {
      const mine = (p: SimPlatform) => runs.filter((r) => simPlatform(r.udid) === p)
      // An unreadable process list of one platform must not keep the devices of the other one running
      try {
        ios?.shutdownDetached(mine('ios'))
      } finally {
        android.shutdownDetached(mine('android'))
      }
    },
    frame: (u) => of(u).frame(u),
    tree: (u) => of(u).tree(u),
    secretFocus: async (u) => (await of(u).secretFocus?.(u)) ?? null,
    size: (u) => of(u).size(u),
    inputBlocked: (u) => of(u).inputBlocked(u),
    repairInput: (u) => of(u).repairInput(u),
    input: (u, screen, i) => of(u).input(u, screen, i),
    paste: (u, text) => of(u).paste(u, text),
    rotate: (u, o) => of(u).rotate(u, o),
    appearance: (u, mode) => of(u).appearance(u, mode),
    screenshot: (u, opts) => of(u).screenshot(u, opts),
    stream: (u, onFrame, onEnd) => of(u).stream(u, onFrame, onEnd),
    preview: (u, onImage, onEnd) => of(u).preview(u, onImage, onEnd),
    record: (u, path) => of(u).record(u, path),
    // A folder is an iOS app, a file an Android app
    appInfo: (path) => (/\.apk$/i.test(path) ? android : (ios ?? android)).appInfo(path),
    install: (u, path) => of(u).install(u, path),
    launch: (u, id) => of(u).launch(u, id),
    openUrl: (u, url) => of(u).openUrl(u, url),
    logs: (u, opts) => of(u).logs(u, opts),
    release: (u) => of(u).release(u)
  }
}
