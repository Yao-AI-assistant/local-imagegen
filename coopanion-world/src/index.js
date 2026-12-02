// 本地生图 · 桌宠 World 端（Coopanion）
//
// 与 DSH 插件共用同一套 lib/host 核心（runtime 安装、模型下载、sd-server 监管、
// 生成），差别只在外壳：
//   * 数据目录由 Coopanion 的 ctx.dataDir 决定，并可在配置里改成别的绝对路径；
//   * 没有 loopback 控制 API，也没有 DSH 面板 —— 面板换成 World 的 webUi()；
//   * 工具仍然叫 local_image_status / local_image_generate。
//
// 数据目录可以直接指向已有的那份（比如 DSH 插件的数据目录），
// 已经下好的 runtime 和模型不用再下一遍。

import path from 'node:path'
import { readFile, readdir } from 'node:fs/promises'

import { Store, fileSize } from './core/store.js'
import { Jobs } from './core/downloader.js'
import { SdServer } from './core/supervisor.js'
import { generate, SAMPLERS, SCHEDULERS } from './core/generator.js'
import { MODELS } from './core/catalog.js'
import { installedBuilds, installBuild, installModel, uninstallBuild } from './core/binaries.js'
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
    for (const key of ['modelsDir', 'galleryDir', 'defaultModelId']) {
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
    Object.assign(this.settings, patch)
  }
}

const declarations = [
  {
    name: 'local_image_status',
    description: 'Show the local image runtime, installed models and server state.',
    tags: ['read'],
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'local_image_generate',
    description: 'Generate a local image with an installed model. Returns image attachments; does not publish them.',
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
    await this.server.dispose().catch(() => {})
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
    const builds = await installedBuilds(this.store)
    const onDisk = this.store.installedModels()
    const server = this.server.status()
    return {
      dataDir: this.store.root,
      modelsDir: this.store.modelsDir,
      galleryDir: this.store.galleryDir,
      settings: {
        build: this.store.activeBuild,
        backend: this.store.settings.backend || '',
        maxVram: this.store.settings.maxVram,
        threads: this.store.settings.threads,
        sdPort: await this.portOnDisk(),
        defaultModelId: this.store.resolveDefaultModel(),
      },
      builds: builds.map((b) => ({ id: b.id, label: b.label, accel: b.accel, installed: b.installed, active: b.active, note: b.note })),
      models: MODELS.map((m) => ({
        id: m.id,
        name: m.name,
        note: m.note,
        repo: m.repo,
        installed: onDisk.includes(m.file),
        size: m.sizeHint,
      })),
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
    const text = [
      `数据目录 ${snap.dataDir}`,
      `运行时 ${snap.builds.filter((b) => b.installed).map((b) => b.id).join(', ') || '未安装'}（当前 ${snap.settings.build || '无'}）`,
      `模型 ${snap.models.filter((m) => m.installed).map((m) => m.name).join(', ') || '未下载'}`,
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
    const task = this.pending.then(() => this.draw(args))
    this.pending = task.catch(() => {})
    return task
  }

  async draw (args) {
    try {
      const modelId = String(args.modelId || this.store.resolveDefaultModel() || '')
      if (!modelId) throw new Error('还没有可用的模型：先在面板「运行时与模型」里下载一个')
      if (!String(args.prompt || '').trim()) throw new Error('prompt 不能为空')
      await this.server.start({ modelId, backend: this.store.settings.backend || undefined })
      const result = await generate(this.store, this.server, { ...args, batch: 1 })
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
      return { text: `本地出图失败：${error.message}`, failed: true }
    }
  }
  // ---- 面板 -------------------------------------------------------------

  async invoke (panel, method, args = []) {
    // 面板走 ctx.invoke(method, 对象)，工具那边按老习惯传数组；两种都接。
    const arg = Array.isArray(args) ? (args[0] || {}) : (args && typeof args === 'object' ? args : {})
    const id = String(arg.id || '')

    if (panel === 'setup') {
      if (method === 'state') return this.snapshot()
      if (method === 'install-build') {
        const install = installBuild(this.store, id, this.jobs)
        install.promise.catch(() => {})
        return { jobId: install.jobId }
      }
      if (method === 'install-model') {
        const install = installModel(this.store, id, this.jobs)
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
        await this.store.patchSettings({ defaultModelId: id })
        return { ok: true }
      }
      if (method === 'hardware') return probeHardware()
    }

    if (panel === 'gen') {
      if (method === 'state') {
        const snap = await this.snapshot()
        return {
          ready: snap.server.state === 'ready',
          server: snap.server,
          modelId: snap.settings.defaultModelId,
          models: snap.models.filter((m) => m.installed).map((m) => ({ id: m.id, name: m.name })),
          samplers: SAMPLERS,
          schedulers: SCHEDULERS,
          last: snap.last,
        }
      }
      if (method === 'generate') return this.startRun(arg)
      if (method === 'run') return this.runState()
      if (method === 'stop') {
        await this.server.stop()
        if (this.run && this.run.state === 'running') {
          this.run.state = 'stopped'
          this.run.message = '已停止本地服务'
        }
        return { ok: true }
      }
    }

    if (panel === 'draw') {
      if (method === 'start') return this.startRun(arg)
      if (method === 'run') return this.runState()
      if (method === 'stop') {
        await this.server.stop()
        if (this.run && this.run.state === 'running') { this.run.state = 'stopped'; this.run.message = '已停止本地服务' }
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
    const modelId = String(arg.modelId || this.store.resolveDefaultModel() || '')
    if (!modelId) throw new Error('没有已安装的模型')
    const run = { state: 'running', message: '加载模型…', startedAt: Date.now(), images: [], preview: '' }
    this.run = run
    const task = this.pending.then(async () => {
      await this.server.start({ modelId, backend: this.store.settings.backend || undefined })
      run.message = '正在采样…'
      return generate(this.store, this.server, { ...arg, modelId, batch: Number(arg.batch) || 1 })
    })
    this.pending = task.catch(() => {})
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
        { id: 'setup', title: en ? 'Runtime & models' : '运行时与模型', description: en ? 'Install the sd.cpp runtime and checkpoints.' : '装 sd.cpp 运行时和底模。' },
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
                description: en ? 'Optional override; blank uses <data dir>/models.' : '可选覆盖；留空用数据目录下的 models。',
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
        zh: d.name === 'local_image_status' ? '查看本地运行时、模型与服务状态' : '用本机模型出图并返回附件',
        en: d.description,
      },
    })),
    events: [],
  },
}