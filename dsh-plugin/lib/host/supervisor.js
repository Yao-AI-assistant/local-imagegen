// Owns the stable-diffusion.cpp server child process: one process per loaded
// model, because switching checkpoints means restarting with another `-m`.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { buildById } from './catalog.js'

const READY_TIMEOUT_MS = 180000

export class SdServer {
  constructor (store) {
    this.store = store
    this.child = null
    this.state = 'stopped'
    this.modelId = ''
    this.backend = ''
    this.startedAt = 0
    this.lastError = ''
    this.logs = []
    this.queue = Promise.resolve()
  }

  get port () { return this.store.settings.sdPort || 12345 }
  get baseUrl () { return `http://127.0.0.1:${this.port}` }

  log (line) {
    const text = String(line).replace(/\r$/, '')
    this.logs.push(text)
    if (this.logs.length > 400) this.logs.splice(0, this.logs.length - 400)
  }

  status () {
    const model = this.modelFile && path.basename(this.modelFile)
    return {
      state: this.state,
      modelId: this.modelId,
      modelName: model || '',
      backend: this.backend,
      port: this.port,
      pid: this.child?.pid || 0,
      uptimeMs: this.startedAt ? Date.now() - this.startedAt : 0,
      lastError: this.lastError,
      logs: this.logs.slice(-40),
    }
  }

  async probeDevices (exe) {
    const cli = path.join(path.dirname(exe), process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli')
    try {
      await fsp.access(cli)
    } catch {
      return []
    }
    return new Promise((resolve) => {
      const child = spawn(cli, ['--list-devices'], { cwd: path.dirname(exe), windowsHide: true })
      let out = ''
      child.stdout.on('data', (d) => { out += d })
      child.stderr.on('data', (d) => { out += d })
      child.on('error', () => resolve([]))
      child.on('exit', () => {
        const devices = out.split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => /^(Vulkan|CPU|CUDA|ROCm|Metal)\d/i.test(l) || /^Available devices/i.test(l))
        resolve(devices)
      })
    })
  }

  /** Resolve the --backend value for the active build + user preference. */
  async pickBackend (exe, wanted) {
    const build = buildById(this.store.activeBuild)
    const accel = wanted || build?.accel || 'cpu'
    const exe_dir = path.dirname(exe)
    const devices = await this.probeDevices(exe)
    this.log(`devices: ${devices.join(' / ') || '(probe unavailable)'}`)
    if (accel === 'cpu') return ''
    const prefix = accel === 'cuda' ? 'CUDA' : accel === 'rocm' ? 'ROCm' : accel === 'vulkan' ? 'Vulkan' : 'CPU'
    const found = devices.find((d) => d.startsWith(prefix))
    if (found) return found.split(/\s+/)[0]
    this.log(`no ${prefix} device reported; falling back to CPU scheduling`)
    void exe_dir
    return ''
  }

  async verify () {
    try {
      const res = await fetch(`${this.baseUrl}/sdcpp/v1/models/status`, { redirect: 'error', signal: AbortSignal.timeout(4000) })
      return res.ok
    } catch {
      return false
    }
  }

  async waitReady () {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      if (!this.child) throw new Error('server exited before becoming ready:\n' + this.logs.slice(-12).join('\n'))
      if (await this.verify()) {
        this.state = 'ready'
        return
      }
      await new Promise((r) => setTimeout(r, 700))
    }
    throw new Error(`server did not become ready in ${READY_TIMEOUT_MS / 1000}s\n` + this.logs.slice(-12).join('\n'))
  }

  async start ({ modelId, backend, maxVram, threads, extraArgs }) {
    const run = () => this.#startInner({ modelId, backend, maxVram, threads, extraArgs })
    const next = this.queue.then(run, run)
    this.queue = next.catch(() => {})
    return next
  }

  async #startInner ({ modelId, backend, maxVram, threads, extraArgs }) {
    if (this.store.settings.mode !== 'local') throw new Error('仅本机模式可启动服务')
    const model = this.store.findModel(modelId)
    if (!model) throw new Error(`未找到本机模型，请检查 ${this.store.modelsDir}`)
    const exe = this.store.binaryPath()
    if (!exe) throw new Error('尚未安装 runtime：先在控制面板里安装一个构建')
    try {
      await fsp.access(exe)
    } catch {
      throw new Error(`runtime 可执行文件缺失: ${exe}`)
    }
    const modelFile = model.path
    try {
      await fsp.access(modelFile)
    } catch {
      throw new Error(`模型文件缺失: ${modelFile}`)
    }
    if (this.state === 'ready' && this.modelId === modelId && this.modelFile === modelFile && this.child) return this.status()

    if (this.store.settings.mode !== 'local') throw new Error('已切换模式，取消本机启动')
    await this.stop()
    this.modelFile = modelFile
    this.state = 'starting'
    this.lastError = ''
    this.modelId = modelId
    this.logs = []
    this.log(`starting ${path.basename(exe)} model=${model.file}`)

    const dev = await this.pickBackend(exe, backend)
    const args = [
      '-m', modelFile,
      '--listen-ip', '127.0.0.1',
      '--listen-port', String(this.port),
      '--output-dir', this.store.galleryDir,
      '--model-dir', path.dirname(modelFile),
      '--lora-model-dir', this.store.loraDir,
    ]
    if (dev) args.push('--backend', dev)
    const vram = Number(maxVram ?? this.store.settings.maxVram ?? 0)
    if (vram > 0) args.push('--max-vram', String(vram))
    const th = Number(threads ?? this.store.settings.threads ?? 0)
    if (th > 0) args.push('-t', String(th))
    if (Array.isArray(extraArgs)) args.push(...extraArgs.filter((a) => typeof a === 'string' && a.trim()))
    this.backend = dev || 'CPU'
    this.log(`args: ${args.map((a) => (/\s/.test(a) ? JSON.stringify(a) : a)).join(' ')}`)

    if (this.store.settings.mode !== 'local') {
      this.state = 'stopped'
      throw new Error('已切换模式，取消本机启动')
    }
    const child = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true })
    this.child = child
    child.stdout.on('data', (d) => this.log(d))
    child.stderr.on('data', (d) => this.log(d))
    child.on('exit', (code, signal) => {
      this.log(`exit code=${code} signal=${signal || ''}`)
      this.state = 'stopped'
      this.child = null
      this.startedAt = 0
      if (code !== 0) this.lastError = `server exited with code ${code}`
    })
    this.startedAt = Date.now()

    try {
      await this.waitReady()
    } catch (error) {
      this.lastError = String(error.message)
      await this.stop()
      this.state = 'failed'
      throw error
    }
    return this.status()
  }

  async stop () {
    const child = this.child
    if (!child) {
      this.state = 'stopped'
      return this.status()
    }
    this.state = 'stopping'
    this.child = null
    await new Promise((resolve) => {
      let settled = false
      const done = () => {
        if (settled) return
        settled = true
        resolve()
      }
      child.once('exit', done)
      try {
        child.kill()
        if (process.platform === 'win32') {
          // Windows ignores SIGTERM for console children of this kind; the
          // taskkill fallback makes model switching reliable.
          setTimeout(() => {
            try { spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }) } catch { /* gone */ }
          }, 1200)
        }
        setTimeout(done, 6000)
      } catch {
        done()
      }
    })
    this.state = 'stopped'
    this.startedAt = 0
    return this.status()
  }

  /** POST JSON to the sd.cpp server and return the parsed JSON body. */
  async post (route, body, timeoutMs = 900000) {
    if (this.state !== 'ready') throw new Error('本地服务未就绪')
    const res = await fetch(`${this.baseUrl}${route}`, {
      method: 'POST', redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`sd-server ${res.status}: ${text.slice(0, 500)}`)
    try {
      return JSON.parse(text)
    } catch {
      return { raw: text }
    }
  }

  async get (route, timeoutMs = 30000) {
    const res = await fetch(`${this.baseUrl}${route}`, { redirect: 'error', signal: AbortSignal.timeout(timeoutMs) })
    const text = await res.text()
    if (!res.ok) throw new Error(`sd-server ${res.status}: ${text.slice(0, 300)}`)
    try {
      return JSON.parse(text)
    } catch {
      return { raw: text }
    }
  }

  /** Progress snapshot from the A1111-compatible route. */
  async progress () {
    try {
      return await this.get('/sdapi/v1/progress', 5000)
    } catch {
      return null
    }
  }

  async dispose () {
    await this.stop()
    if (this.logFileHandle) {
      try { fs.closeSync(this.logFileHandle) } catch { /* ignored */ }
    }
  }
}
