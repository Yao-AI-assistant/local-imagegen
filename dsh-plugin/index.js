// Host half of local-imagegen.
//
// Responsibilities:
//   * own the data directory (binaries, models, gallery)
//   * supervise one sd-server process at a time
//   * run the loopback control API the panel talks to
//   * expose the three agent tools
//
// The panel finds this API by probing a small fixed port range, so no
// host->client channel is needed and the component stays plain fetch + JSON.

import { Store } from './lib/host/store.js'
import { Jobs } from './lib/host/downloader.js'
import { SdServer } from './lib/host/supervisor.js'
import { createControlServer } from './lib/host/api.js'
import { registerTools } from './lib/host/tools.js'
import { installedBuilds, installBuild } from './lib/host/binaries.js'
import { probeHardware } from './lib/host/hardware.js'

export const inject = ['tools']

const PORT_BASE = 31234
const PORT_TRIES = 20

export function apply (ctx, config = {}) {
  const store = new Store()
  const jobs = new Jobs()
  const server = new SdServer(store)
  let boundPort = 0

  const control = createControlServer({
    store,
    server,
    jobs,
    resolveApiPort: () => boundPort || PORT_BASE,
  })

  let httpServer = null

  const boot = async () => {
    await store.ensure()
    const preferred = Number(config.apiPort) > 0 ? Number(config.apiPort) : PORT_BASE
    for (let i = 0; i < PORT_TRIES && !httpServer; i += 1) {
      try {
        httpServer = await control.listen(preferred + i)
        boundPort = preferred + i
      } catch (error) {
        if (i === PORT_TRIES - 1) {
          console.error('[local-imagegen] 控制 API 无法监听端口', error)
          return
        }
      }
    }
    console.log(`[local-imagegen] 控制 API: http://127.0.0.1:${boundPort} · 数据目录 ${store.root}`)

    if (store.settings.mode !== 'local') return
    const builds = await installedBuilds(store)
    if (builds.every((build) => !build.installed)) {
      const hardware = await probeHardware().catch(() => null)
      const wanted = hardware?.recommended || 'win-cpu-x64'
      const build = builds.find((item) => item.id === wanted) || builds[0]
      if (build && store.settings.mode === 'local') {
        console.log(`[local-imagegen] 首次运行，后台下载运行时 ${build.id}`)
        const install = installBuild(store, build.id, jobs)
        install.promise.catch((error) => {
          console.error('[local-imagegen] 运行时自动下载失败', error)
        })
      }
    }
  }

  ctx.effect(() => {
    boot().catch((error) => console.error('[local-imagegen] 启动失败', error))
    return () => {
      try {
        httpServer?.close()
      } catch { /* ignore */ }
      server.dispose().catch(() => {})
    }
  })

  ctx.effect(() => registerTools({ ctx, store, server, jobs }))
}
