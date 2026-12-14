// Agent-facing tools use the same destination and local inventory as the panel.
import fsp from 'node:fs/promises'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { generationServer, testRemote } from './connection.js'
import { installedBuilds, installBuild } from './binaries.js'
import { generate } from './generator.js'

function text (value) {
  return [{ type: 'text', text: value }]
}

const output = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => text(JSON.stringify(value, null, 2)),
}

async function readInitImage (source) {
  if (!source) return ''
  if (source.startsWith('data:') || source.length > 4096) return source
  const buf = await fsp.readFile(source)
  return buf.toString('base64')
}

export function registerTools ({ ctx, store, server, jobs }) {
  const disposers = []

  async function status () {
    const { mode, remoteUrl, timeoutSec } = store.settings
    const common = { mode, dataDir: store.root, galleryDir: store.galleryDir }
    if (mode !== 'local') return {
      ...common, remoteUrl, timeoutSec, models: [], loras: [], builds: [], server: { state: 'remote' },
      note: '模型由远端 sd-server 管理。生成会向该地址发送提示词和参考图。',
    }
    const builds = await installedBuilds(store)
    return {
      ...common, modelsDir: store.modelsDir, loraDir: store.loraDir,
      models: store.models(), loras: store.loras(), server: server.status(),
      build: store.activeBuild || '(未安装)',
      builds: builds.map(({ id, accel, installed }) => ({ id, accel, installed })),
      note: builds.every((b) => !b.installed) ? '请在面板安装运行时，或使用 install-build。' : '请将自备模型放入模型目录。',
    }
  }

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_status',
    description: 'Report the configured generation destination, local models and runtime or remote sd-server address. Set test=true to check the configured remote connection.',
    parameters: { test: { type: 'boolean', description: 'Test the saved remote sd-server when in remote mode.' } },
    output,
    async execute (args = {}) {
      const result = await status()
      if (args.test && result.mode === 'remote') result.connection = await testRemote(result)
      return result
    },
  })))

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_models',
    description: 'List user-provided checkpoints and LoRAs or install a local runtime. Remote models are managed on the server.',
    parameters: {
      action: { type: 'string', required: true, description: 'list | install-build' },
      id: { type: 'string', description: 'Runtime build id for install-build.' },
    },
    output,
    async execute (args) {
      const action = String(args.action || 'list')
      if (action === 'list') return status()
      if (action === 'install-build') {
        if (store.settings.mode !== 'local') throw new Error('远端模式无需安装本机运行时')
        const install = installBuild(store, String(args.id || ''), jobs)
        install.promise.catch(() => {})
        return { queued: String(args.id || ''), jobId: install.jobId, note: '后台下载中，面板会显示进度；也可用 local_imagegen_status 查看结果' }
      }
      throw new Error('仅支持 list 和 install-build。已关闭模型下载和删除，请自备 checkpoints/ 和 loras/ 文件。')
    },
  })))

  disposers.push(ctx.tools.register(defineTool({
    name: 'local_imagegen_generate',
    description: 'Generate with the configured sd-server. Remote mode sends prompts and reference images to the saved address. Check local_imagegen_status before sending sensitive inputs. Returns local PNG paths and seeds.',
    parameters: {
      prompt: { type: 'string', required: true, description: 'Positive prompt.' },
      negativePrompt: { type: 'string', description: 'What to avoid.' },
      modelId: { type: 'string', description: 'Local only. Model id from local_imagegen_models; defaults to the panel default.' },
      width: { type: 'integer', description: 'Pixels, multiple of 8. Default 512.' },
      height: { type: 'integer', description: 'Pixels, multiple of 8. Default 512.' },
      steps: { type: 'integer', description: 'Sampling steps, default 20.' },
      cfg: { type: 'number', description: 'CFG scale, default 7.' },
      sampler: { type: 'string', description: 'Sampling method, default euler_a.' },
      scheduler: { type: 'string', description: 'Scheduler, default karras.' },
      seed: { type: 'integer', description: 'Seed; omit for random.' },
      batch: { type: 'integer', description: 'How many images, 1-8. Default 1.' },
      initImage: { type: 'string', description: 'Optional absolute path or data URL of a starting image (img2img).' },
      strength: { type: 'number', description: 'img2img denoising strength, default 0.6.' },
      hires: { type: 'boolean', description: 'Run a second img2img pass at hiresScale times the size.' },
      hiresScale: { type: 'number', description: 'Hires multiplier, default 1.25. Values above 1.5 usually run out of memory on integrated GPUs.' },
      hiresSteps: { type: 'integer', description: 'Steps of the hires pass, default half of steps.' },
      hiresStrength: { type: 'number', description: 'Hires denoising strength, default 0.5.' },
    },
    output: {
      ...output,
      render: (_args, value) => text([`生成完成：${value.count} 张，用时 ${value.seconds}s`, ...value.files.map((f) => `- ${f}`)].join('\n')),
    },
    async execute (args) {
      const target = await generationServer(store, server, args)
      const result = await generate(store, target, {
        ...args,
        initImage: await readInitImage(args.initImage),
        hires: args.hires
          ? { enabled: true, scale: args.hiresScale, steps: args.hiresSteps, denoisingStrength: args.hiresStrength }
          : { enabled: false },
      })
      return {
        count: result.images.length,
        seconds: Number(result.seconds.toFixed(1)),
        mode: result.mode,
        files: result.images.map((image) => image.file),
        seeds: result.images.map((image) => image.seed),
        width: result.images[0].width,
        height: result.images[0].height,
      }
    },
  })))

  return () => {
    for (const dispose of disposers) {
      try { dispose() } catch { /* ignore */ }
    }
  }
}
