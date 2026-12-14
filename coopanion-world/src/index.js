// 本地生图 · Coopanion World
import path from 'node:path'
import { readFile, readdir } from 'node:fs/promises'

import { Store, fileSize } from './core/store.js'
import { Jobs } from './core/downloader.js'
import { SdServer } from './core/supervisor.js'
import { generate, SAMPLERS, SCHEDULERS } from './core/generator.js'
import { connection, remoteClient } from './core/remote.js'
import { installedBuilds, installBuild, uninstallBuild } from './core/binaries.js'
import { probeHardware } from './core/hardware.js'

const ABS = (value, name) => {
  const text = String(value ?? '').trim()
  if (!text) return ''
  if (!path.isAbsolute(text)) throw new Error(`${name} 必须是绝对路径`)
  return text
}

/** 配置里的覆盖项写进 settings.json，面板与工具都看同一份。 */
class WorldStore extends Store {
  constructor (root, cfg = {}) {
    super(root)
    const patch = {}
    for (const key of ['modelsDir', 'galleryDir']) {
      const value = ABS(cfg[key], key)
      if (value) patch[key] = value
    }
    // build 是 <bin>/<build-id> 里的目录名，不是路径，别按绝对路径校验。
    const buildId = String(cfg.build ?? '').trim()
    if (buildId) patch.build = path.basename(buildId)
    for (const key of ['sdPort', 'maxVram', 'threads']) {
      const n = Number(cfg[key])
      if (Number.isFinite(n) && n >= 0) patch[key] = Math.round(n)
    }
    const backend = String(cfg.backend ?? '').trim()
    if (backend) patch.backend = backend
    if (cfg.defaultModelId) patch.defaultModelId = String(cfg.defaultModelId).trim()
    for (const key of ['mode', 'remoteUrl', 'timeoutSec']) {
      if (cfg[key] != null) patch[key] = cfg[key]
    }
    Object.assign(this.settings, patch)
  }
}

const declarations = [
  {
    name: 'local_image_status',
    description: 'Show the active image server mode, runtime, checkpoints and LoRAs.',
    tags: ['read'],
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'local_image_generate',
    description: 'Generate an image using the configured local or remote sd-server. Remote mode sends prompts to that server. Returns image attachments; does not publish them.',
    tags: ['write'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string' },
        negativePrompt: { type: 'string' },
        modelId: { type: 'string' },
        width: { type: 'integer', minimum: 64, maximum: 2048 },
        height: { type: 'integer', minimum: 64, maximum: 2048 },
        steps: { type: 'integer', minimum: 1, maximum: 150 },
        seed: { type: 'integer', minimum: 1 },
      },
    },
  },
]
export class LocalImageWorld {
  id = 'local-imagegen'
  label = '本地生图'

  constructor (ctx) {
    if (!ctx?.dataDir) throw new Error('World dataDir is required')
    const configured = ABS(ctx.cfg?.dataDir, 'dataDir')
    const root = configured || path.join(ctx.dataDir, 'local-imagegen')
    this.store = new WorldStore(root, ctx.cfg || {})
    this.jobs = new Jobs()
    this.server = new SdServer(this.store)
    this.shutdown = new AbortController()
    this.remoteState = { state: 'untested' }
    this.pending = Promise.resolve()
    this.closed = false
    this.lastResult = []
    this.run = null
  }

  envPromptVars () { return null }

  async start () {
    await this.store.ensure()
  }

  async stop () {
    this.closed = true
    this.shutdown.abort()
    if (this.server.child) await this.server.dispose().catch(() => {})
    await this.pending.catch(() => {})
  }

  // ---- 状态 -------------------------------------------------------------

  /** settings.json 里现写的端口：手改过这份也能立刻在面板看到。 */
  async portOnDisk () {
    try {
      const fresh = JSON.parse(await readFile(this.store.settingsFile, 'utf8'))
      const n = Number(fresh.sdPort)
      if (Number.isFinite(n) && n > 0) return Math.round(n)
    } catch {}
    return this.store.settings.sdPort
  }

  async snapshot () {
    const { mode, remoteUrl, timeoutSec } = this.store.settings
    const builds = mode === 'remote' ? [] : await installedBuilds(this.store)
    const onDisk = mode === 'remote' ? [] : this.store.installedModels()
    const server = mode === 'remote' ? this.remoteState : this.server.status()
    return {
      dataDir: this.store.root,
      modelsDir: this.store.modelsDir,
      galleryDir: this.store.galleryDir,
      loraDir: this.store.loraDir,
      loras: this.store.installedLoras(),
      settings: {
        mode, remoteUrl, timeoutSec,
        build: this.store.activeBuild,
        backend: this.store.settings.backend || '',
        maxVram: this.store.settings.maxVram,
        threads: this.store.settings.threads,
        sdPort: await this.portOnDisk(),
        defaultModelId: this.store.resolveDefaultModel(onDisk),
      },
      builds: builds.map((b) => ({ id: b.id, label: b.label, accel: b.accel, installed: b.installed, active: b.active, note: b.note })),
      models: onDisk.map(file => ({ id: file, file, name: file, installed: true })),
      server: {
        state: server.state,
        modelId: server.modelId,
        modelName: server.modelName,
        backend: server.backend,
        port: server.port,
        pid: server.pid,
        lastError: server.lastError,
      },
      last: this.lastResult,
    }
  }

  async statusText () {
    const snap = await this.snapshot()
    if (snap.settings.mode === 'remote') {
      return { text: ['远端 sd-server', snap.settings.remoteUrl, snap.server.state, snap.server.lastError].filter(Boolean).join(' · '), data: snap }
    }
    const text = [
      '本机模式',
      `数据目录 ${snap.dataDir}`,
      `运行时 ${snap.builds.filter((b) => b.installed).map((b) => b.id).join(', ') || '未安装'}（当前 ${snap.settings.build || '无'}）`,
      `模型 ${snap.models.filter((m) => m.installed).map((m) => m.name).join(', ') || '请将自备底模放入 ' + snap.modelsDir}`,
      `服务 ${snap.server.state}${snap.server.modelName ? ' · ' + snap.server.modelName : ''}${snap.server.lastError ? ' · ' + snap.server.lastError : ''}`,
    ]
    return { text: text.join('\n'), data: snap }
  }

  tools () {
    return declarations.map((d) => ({
      ...d,
      handler: async (args) => (d.name === 'local_image_status' ? this.statusText() : this.enqueueDraw(args)),
    }))
  }

  // ---- 生成 -------------------------------------------------------------

  enqueueDraw (args) {
    if (this.closed) return Promise.resolve({ text: 'World 正在关闭', failed: true })
    return this.enqueue(() => this.draw(args))
  }

  enqueue (work) {
    this.busy = (this.busy || 0) + 1
    const task = this.pending.then(work).finally(() => { this.busy-- })
    this.pending = task.catch(() => {})
    return task
  }

  async render (args, run) {
    if (this.closed) throw new Error('World 正在关闭')
    const settings = connection(this.store.settings)
    const options = { timeoutMs: settings.timeoutSec * 1000 }
    if (settings.mode === 'remote') {
      if (args.initImage && !args.maskImage && !String(args.prompt || '').trim()) throw new Error('远端图生图需要填写提示词')
      try {
        const client = remoteClient(settings, this.shutdown.signal)
        const result = await generate(this.store, client, args, options)
        this.remoteState = { state: 'ready' }
        return { ...result, modelId: '远端当前模型' }
      } catch (error) {
        this.remoteState = { state: 'failed', lastError: error.message }
        throw error
      }
    }
    const modelId = String(args.modelId || this.store.resolveDefaultModel())
    if (!modelId) throw new Error('请先将自备底模放入 ' + this.store.modelsDir)
    await this.server.start({ modelId, backend: this.store.settings.backend || undefined })
    if (run) run.message = '正在采样…'
    return { ...await generate(this.store, this.server, args, options), modelId }
  }

  async draw (args) {
    try {
      if (!String(args.prompt || '').trim() && !args.initImage) throw new Error('prompt 不能为空')
      const result = await this.render({ ...args, batch: 1 })
      const modelId = result.modelId
      const blobs = []
      const names = []
      for (const item of result.images) {
        const bytes = await readFile(item.file)
        if (bytes.length > 5 * 1024 * 1024) throw new Error('图片超过 5 MiB 附件上限')
        blobs.push({ bytes, mime: 'image/png', name: path.basename(item.file) })
        names.push(path.basename(item.file))
      }
      this.lastResult = names
      return { text: `出图 ${names.length} 张，用时 ${result.seconds.toFixed(1)} 秒（${modelId}）。文件：${names.join(', ')}`, blobs }
    } catch (error) {
      return { text: `出图失败：${error.message}`, failed: true }
    }
  }
  // ---- 面板 -------------------------------------------------------------

  async invoke (panel, method, args = []) {
    // 面板走 ctx.invoke(method, 对象)，工具那边按老习惯传数组；两种都接。
    const arg = Array.isArray(args) ? (args[0] || {}) : (args && typeof args === 'object' ? args : {})
    const id = String(arg.id || '')

    if (panel === 'setup') {
      if (method === 'state') return this.snapshot()
      if (method === 'test-remote') {
        const candidate = connection({ ...this.store.settings, ...arg, mode: 'remote' })
        const current = this.store.settings.mode === 'remote' && candidate.remoteUrl === this.store.settings.remoteUrl
        try {
          await remoteClient(candidate, this.shutdown.signal).get('/sdapi/v1/options')
          if (current) this.remoteState = { state: 'ready' }
          return { ok: true }
        } catch (error) {
          if (current) this.remoteState = { state: 'failed', lastError: error.message }
          throw error
        }
      }
      if (method === 'set-connection') {
        const candidate = connection({ ...this.store.settings, ...arg })
        if (this.server.child && candidate.mode === 'remote') throw new Error('请先在出图面板停止本机服务，再切到远端')
        if (this.busy) throw new Error('出图期间无法更改连接')
        await this.store.patchSettings(candidate)
        this.remoteState = { state: 'untested' }
        return { ok: true }
      }
      if (method === 'install-build') {
        const install = installBuild(this.store, id, this.jobs)
        install.promise.catch(() => {})
        return { jobId: install.jobId }
      }
      if (method === 'job') return this.jobs.get(id)
      if (method === 'uninstall-build') {
        await uninstallBuild(this.store, id)
        return { ok: true }
      }
      if (method === 'set-build') {
        await this.store.patchSettings({ build: id })
        return { ok: true }
      }
      if (method === 'set-backend') {
        await this.store.patchSettings({ backend: id === 'auto' ? '' : id })
        return { ok: true }
      }
      if (method === 'set-default-model') {
        this.store.modelPath(id)
        await this.store.patchSettings({ defaultModelId: id })
        return { ok: true }
      }
      if (method === 'hardware') return probeHardware()
    }

    if (panel === 'draw' || panel === 'gen') {
      if (method === 'state') {
        const snap = await this.snapshot()
        return {
          mode: snap.settings.mode,
          remoteUrl: snap.settings.remoteUrl,
          ready: snap.server.state === 'ready',
          server: snap.server,
          modelId: snap.settings.defaultModelId,
          models: snap.models.filter((m) => m.installed).map((m) => ({ id: m.id, name: m.name })),
          samplers: SAMPLERS,
          schedulers: SCHEDULERS,
          last: snap.last,
        }
      }
      if (method === 'generate' || method === 'start') return this.startRun(arg)
      if (method === 'run') return this.runState()
      if (method === 'stop') {
        if (this.store.settings.mode !== 'local') return { ok: false, message: '远端服务由服务端管理' }
        await this.server.stop()
        if (this.run && this.run.state === 'running') {
          this.run.state = 'stopped'
          this.run.message = '已停止本地服务'
        }
        return { ok: true }
      }
    }

    if (panel === 'gallery') {
      if (method === 'list') return this.galleryList(Number(arg.limit) || 24)
      if (method === 'image') return this.galleryImage(String(arg.name || ''))
    }

    throw new Error(`未知方法：${panel}/${method}`)
  }

  /** 面板出图和工具出图排同一条队列，结果留给面板轮询。 */
  startRun (arg) {
    if (this.closed) throw new Error('World 正在关闭')
    const remote = this.store.settings.mode === 'remote'
    const run = { state: 'running', message: remote ? '正在请求远端…' : '加载模型…', startedAt: Date.now(), images: [], preview: '' }
    this.run = run
    const task = this.enqueue(() => this.render(arg, run))
    task.then(async (result) => {
      run.state = 'done'
      run.message = `${result.seconds.toFixed(1)} 秒 · ${result.mode}`
      run.images = result.images.map((i) => path.basename(i.file))
      this.lastResult = run.images
      if (run.images[0]) {
        try {
          run.preview = (await this.galleryImage(run.images[0])).dataUrl
        } catch { run.preview = '' }
      }
    }).catch((error) => {
      run.state = 'failed'
      run.message = String(error?.message || error)
    })
    return { ok: true }
  }

  runState () {
    const run = this.run
    if (!run) return { state: 'idle' }
    return {
      state: run.state,
      message: run.message,
      images: run.images || [],
      preview: run.preview || '',
      elapsed: (Date.now() - run.startedAt) / 1000,
    }
  }

  async galleryList (limit) {
    let names = []
    try {
      names = await readdir(this.store.galleryDir)
    } catch {
      return []
    }
    const pngs = names.filter((n) => n.toLowerCase().endsWith('.png')).sort().reverse().slice(0, limit)
    const out = []
    for (const name of pngs) {
      const file = path.join(this.store.galleryDir, name)
      let meta = null
      try {
        meta = JSON.parse(await readFile(file.replace(/\.png$/, '.json'), 'utf8'))
      } catch { meta = null }
      out.push({ name, size: await fileSize(file), meta })
    }
    return out
  }

  async galleryImage (name) {
    const file = path.join(this.store.galleryDir, path.basename(name))
    const bytes = await readFile(file)
    return { name: path.basename(file), dataUrl: `data:image/png;base64,${bytes.toString('base64')}` }
  }
  webUi (language = 'zh') {
    const en = language === 'en'
    return {
      label: en ? 'Local image generation' : '本地生图',
      panels: [
  
        { id: 'draw', title: en ? 'Draw' : '出图', description: en ? 'Text-to-image and img2img / inpaint.' : '文生图与图生图 / 局部重绘。' },
        { id: 'setup', title: en ? 'Runtime & models' : '运行时与模型', description: en ? 'Connect to sd-server or manage local runtime and checkpoints.' : '连接远端或配置本机运行时和自备模型。' },
        { id: 'gallery', title: en ? 'Gallery' : '画廊', description: en ? 'Images this World produced.' : '这个 World 存下来的图。' },
      ],
      config: [
        {
          id: 'world:local-imagegen-storage',
          owner: 'world:local-imagegen',
          schema: {
            type: 'object',
            title: en ? 'Storage' : '存储',
            properties: {
              'worlds.local-imagegen.dataDir': {
                type: 'string',
                title: en ? 'Data directory' : '数据目录',
                description: en ? 'Absolute path; blank uses <world data>/local-imagegen. Restart after changing.' : '绝对路径；留空用 World 数据目录下的 local-imagegen。修改后重启。',
              },
              'worlds.local-imagegen.modelsDir': {
                type: 'string',
                title: en ? 'Models directory' : '模型目录',
                description: en ? 'Optional override; blank uses <data dir>/checkpoints.' : '可选覆盖；留空用数据目录下的 checkpoints。',
              },
              'worlds.local-imagegen.galleryDir': {
                type: 'string',
                title: en ? 'Gallery directory' : '出图目录',
                description: en ? 'Optional override; blank uses <data dir>/gallery.' : '可选覆盖；留空用数据目录下的 gallery。',
              },
            },
          },
        },
        {
          id: 'world:local-imagegen-run',
          owner: 'world:local-imagegen',
          schema: {
            type: 'object',
            title: en ? 'Runtime' : '运行',
            properties: {
              'worlds.local-imagegen.build': { type: 'string', title: en ? 'Active build' : '当前运行时' },
              'worlds.local-imagegen.backend': { type: 'string', title: en ? 'Backend (blank = auto)' : '后端（留空自动）' },
              'worlds.local-imagegen.maxVram': { type: 'number', title: en ? 'Max VRAM (GB)' : '显存上限 (GB)' },
              'worlds.local-imagegen.threads': { type: 'number', title: en ? 'CPU threads' : 'CPU 线程' },
              'worlds.local-imagegen.defaultModelId': { type: 'string', title: en ? 'Default model' : '默认模型' },
            },
          },
        },
      ],
      invoke: (panel, method, args) => this.invoke(panel, method, args),
    }
  }
}

export default {
  id: 'local-imagegen',
  label: '本地生图',
  defaults: () => ({
    enabled: false,
    dataDir: '',
    modelsDir: '',
    galleryDir: '',
    build: '',
    backend: '',
    maxVram: 6,
    threads: 0,
    defaultModelId: '',
  }),
  create: (ctx) => new LocalImageWorld(ctx),
  describe: {
    tools: declarations.map((d) => ({
      ...d,
      summary: {
        zh: d.name === 'local_image_status' ? '查看连接模式、模型与服务状态' : '用已配置的本机或远端服务出图并返回附件',
        en: d.description,
      },
    })),
    events: [],
  },
}
