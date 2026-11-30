// Agent-facing tools: the same operations the panel offers, without the UI.
//
// All three return compact, bounded text. Image results come back as absolute
// file paths inside the gallery, which the agent can then present or link.

import fsp from 'node:fs/promises'
import path from 'node:path'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { MODELS, modelById } from './catalog.js'
import { installedBuilds, installBuild, installModel } from './binaries.js'
import { generate } from './generator.js'

function text (value) {
  return [{ type: 'text', text: value }]
}

/** Drop undefined so the tool result stays lossless JSON. */
function clean (value) {
  if (Array.isArray(value)) return value.filter((item) => item !== undefined).map(clean)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = clean(item)
    }
    return out
  }
  return value
}

async function readInitImage (source) {
  if (!source) return ''
  if (source.startsWith('data:') || source.length > 4096) return source
  const buf = await fsp.readFile(source)
  return buf.toString('base64')
}

export function registerTools ({ ctx, store, server, jobs }) {
  const disposers = []

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_status',
    description: 'Report the local image-generation stack: detected GPU/CPU, which backend will be used, installed model files, the sd-server process state and the data directory. Call this before generating if a previous generation failed.',
    parameters: {},
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(JSON.stringify(value, null, 2)),
    },
    async execute () {
      const builds = await installedBuilds(store)
      const installed = store.installedModels()
      return clean({
        dataDir: store.root,
        galleryDir: store.galleryDir,
        build: store.activeBuild || '(未安装)',
        builds: builds.map((b) => ({ id: b.id, installed: b.installed })),
        models: MODELS.map((m) => ({ id: m.id, name: m.name, installed: installed.includes(m.file) })),
        server: server.status(),
        note: builds.every((b) => !b.installed)
          ? '还没有安装 sd.cpp 二进制，请让用户在插件面板的「运行环境」里下载匹配的构建，或调用 local_imagegen_models 的 install-build 动作。'
          : undefined,
      })
    },
  })))

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_models',
    description: 'List, download or delete the local Stable Diffusion models and the sd.cpp runtime build. Downloads run in the background and report progress through the panel; this call returns immediately after queuing.',
    parameters: {
      action: {
        type: 'string',
        required: true,
        description: 'list | download | delete | install-build',
      },
      id: {
        type: 'string',
        description: 'Model id (see list) for download/delete, or build id for install-build.',
      },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(JSON.stringify(value, null, 2)),
    },
    async execute (args) {
      const action = String(args.action || 'list')
      if (action === 'list') {
        const installed = store.installedModels()
        const builds = await installedBuilds(store)
        return clean({
          models: MODELS.map((m) => ({
            id: m.id,
            name: m.name,
            base: m.base,
            approxSizeGB: Math.round((m.sizeHint / 1024 / 1024 / 1024) * 10) / 10,
            installed: installed.includes(m.file),
          })),
          builds: builds.map((b) => ({ id: b.id, accel: b.accel, installed: b.installed })),
        })
      }
      if (action === 'install-build') {
        const install = installBuild(store, String(args.id || ''), jobs)
        install.promise.catch(() => {})
        return { queued: String(args.id || ''), jobId: install.jobId, note: '后台下载中，面板会显示进度；也可用 local_imagegen_status 查看结果' }
      }
      const model = modelById(String(args.id || ''))
      if (!model) throw new Error(`未知模型 id：${args.id}。先调用 action:"list"`)
      if (action === 'download') {
        const install = installModel(store, model.id, jobs)
        install.promise.catch(() => {})
        return { queued: model.id, jobId: install.jobId, file: model.file, approxSizeGB: Math.round((model.sizeHint / 1024 / 1024 / 1024) * 10) / 10 }
      }
      if (action === 'delete') {
        if (server.modelId === model.id) await server.stop()
        await fsp.rm(store.modelPath(model.file), { force: true })
        return { deleted: model.id }
      }
      throw new Error(`未知 action：${action}`)
    },
  })))

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_generate',
    description: 'Generate an image locally with the plugin\'s Stable Diffusion runtime (no cloud API, no API key, no cost). Returns absolute paths of the written PNG files plus their seeds. The first call may take a while because the server loads the model on demand.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Positive prompt.' },
      negativePrompt: { type: 'string', description: 'What to avoid.' },
      modelId: { type: 'string', description: 'Model id from local_imagegen_models; defaults to the panel default.' },
      width: { type: 'integer', description: 'Pixels, multiple of 8. Default 512.' },
      height: { type: 'integer', description: 'Pixels, multiple of 8. Default 512.' },
      steps: { type: 'integer', description: 'Sampling steps, default 20.' },
      cfg: { type: 'number', description: 'CFG scale, default 7.' },
      sampler: { type: 'string', description: 'Sampling method, default euler_a.' },
      scheduler: { type: 'string', description: 'Scheduler, default karras.' },
      seed: { type: 'integer', description: 'Seed; omit for random.' },
      batch: { type: 'integer', description: 'How many images, 1-8. Default 1.' },
      initImage: { type: 'string', description: 'Optional absolute path or base64 of a starting image (img2img).' },
      strength: { type: 'number', description: 'img2img denoising strength, default 0.6.' },
      hires: { type: 'boolean', description: 'Run a second img2img pass at hiresScale times the size.' },
      hiresScale: { type: 'number', description: 'Hires multiplier, default 1.25. Values above 1.5 usually run out of memory on integrated GPUs.' },
      hiresSteps: { type: 'integer', description: 'Steps of the hires pass, default half of steps.' },
      hiresStrength: { type: 'number', description: 'Hires denoising strength, default 0.5.' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value) => text(
        value.error
          ? String(value.error)
          : [`生成完成：${value.count} 张，用时 ${value.seconds}s`, ...value.files.map((f) => `- ${f}`)].join('\n'),
      ),
    },
    async execute (args) {
      const modelId = String(args.modelId || store.resolveDefaultModel())
      const model = modelById(modelId)
      if (!model) throw new Error('没有可用模型：请先让用户在面板里下载一个模型')
      const installed = store.installedModels()
      if (!installed.includes(model.file)) {
        return { error: `模型 ${model.name} 未下载。用 local_imagegen_models 的 download 动作下载 ${model.id}（约 ${Math.round(model.sizeHint / 1024 / 1024 / 1024)} GB）` }
      }
      const builds = await installedBuilds(store)
      if (!builds.some((b) => b.installed)) {
        return { error: 'sd.cpp 运行时还没安装。用 local_imagegen_models 的 install-build 动作安装匹配当前硬件的构建。' }
      }
      const initImage = await readInitImage(args.initImage)
      if (server.state !== 'ready' || server.modelId !== model.id) {
        await server.start({ modelId: model.id })
      }
      const result = await generate(store, server, {
        prompt: args.prompt,
        negativePrompt: args.negativePrompt,
        width: args.width,
        height: args.height,
        steps: args.steps,
        cfg: args.cfg,
        sampler: args.sampler,
        scheduler: args.scheduler,
        seed: args.seed,
        batch: args.batch,
        initImage,
        strength: args.strength,
        hires: args.hires
          ? { enabled: true, scale: args.hiresScale, steps: args.hiresSteps, denoisingStrength: args.hiresStrength }
          : { enabled: false },
      })
      return clean({
        count: result.images.length,
        seconds: Number(result.seconds.toFixed(1)),
        mode: result.mode,
        files: result.images.map((image) => image.file),
        seeds: result.images.map((image) => image.seed),
        width: result.images[0]?.width,
        height: result.images[0]?.height,
      })
    },
  })))

  return () => {
    for (const dispose of disposers) {
      try {
        dispose()
      } catch { /* ignore */ }
    }
  }
}
