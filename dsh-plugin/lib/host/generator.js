// Turning one request into image files.
//
// Two server routes are used, both verified against a running sd.cpp server:
//   * text-to-image  -> POST /sdcpp/v1/img_gen   (async job, sample_params.* nested)
//   * image-to-image -> POST /sdapi/v1/img2img   (A1111 shape, base64 init_images)
// Hires fix is our own second img2img pass on the first result: sd.cpp's built-in
// `hires` block never converged here (600s+, no error), the img2img route is reliable.

import fsp from 'node:fs/promises'
import path from 'node:path'

export const SAMPLERS = [
  'euler', 'euler_a', 'heun', 'dpm2', 'dpm++2s_a', 'dpm++2m', 'dpm++2mv2',
  'ipndm', 'ipndm_v', 'lcm', 'ddim_trailing', 'tcd', 'res_multistep', 'res_2s',
  'er_sde', 'euler_cfg_pp', 'euler_a_cfg_pp', 'euler_ge', 'dpm++2m_sde',
  'dpm++2m_sde_bt', 'lms',
]

export const SCHEDULERS = [
  'discrete', 'normal', 'karras', 'exponential', 'ays', 'gits', 'sgm_uniform',
  'simple', 'smoothstep', 'kl_optimal', 'lcm', 'bong_tangent', 'ltx2',
  'logit_normal', 'flux2', 'flux', 'beta', 'llada_image',
]

export const HIRES_UPSCALERS = [
  'None', 'Lanczos', 'Nearest', 'Latent', 'Latent (nearest)',
  'Latent (nearest-exact)', 'Latent (antialiased)', 'Latent (bicubic)',
  'Latent (bicubic antialiased)',
]

export const DEFAULTS = {
  width: 512,
  height: 512,
  steps: 20,
  cfg: 7,
  sampler: 'euler_a',
  scheduler: 'karras',
  negativePrompt: '',
  batch: 1,
  strength: 0.6,
}

function stamp () {
  const d = new Date()
  const pad = (n, w = 2) => String(n).padStart(w, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${pad(d.getMilliseconds(), 3)}`
}

function randomSeed () {
  return Math.floor(Math.random() * 4294967294) + 1
}

function clamp (value, min, max, fallback) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

/** Normalise whatever the panel or the agent sent into one request object. */
export function normalizeSpec (input = {}) {
  const hires = input.hires || {}
  return {
    prompt: String(input.prompt || '').trim(),
    negativePrompt: String(input.negativePrompt ?? input.negative_prompt ?? DEFAULTS.negativePrompt),
    width: Math.round(clamp(input.width, 64, 2048, DEFAULTS.width) / 8) * 8,
    height: Math.round(clamp(input.height, 64, 2048, DEFAULTS.height) / 8) * 8,
    steps: Math.round(clamp(input.steps, 1, 150, DEFAULTS.steps)),
    cfg: clamp(input.cfg ?? input.cfg_scale, 1, 30, DEFAULTS.cfg),
    sampler: SAMPLERS.includes(input.sampler) ? input.sampler : DEFAULTS.sampler,
    scheduler: SCHEDULERS.includes(input.scheduler) ? input.scheduler : DEFAULTS.scheduler,
    seed: Number.isFinite(Number(input.seed)) && Number(input.seed) > 0 ? Math.floor(Number(input.seed)) : randomSeed(),
    batch: Math.round(clamp(input.batch, 1, 8, DEFAULTS.batch)),
    strength: clamp(input.strength ?? input.denoising_strength, 0.05, 1, DEFAULTS.strength),
    initImage: typeof input.initImage === 'string' && input.initImage.length > 64 ? input.initImage : '',
    maskImage: typeof input.maskImage === 'string' && input.maskImage.length > 64 ? input.maskImage : '',
    hires: {
      enabled: Boolean(hires.enabled),
      scale: clamp(hires.scale, 1.1, 4, 1.25),
      steps: Math.round(clamp(hires.steps, 1, 100, Math.max(6, Math.round(DEFAULTS.steps / 2)))),
      denoisingStrength: clamp(hires.denoisingStrength ?? hires.denoising_strength, 0.05, 1, 0.5),
      upscaler: HIRES_UPSCALERS.includes(hires.upscaler) ? hires.upscaler : 'Latent (bicubic)',
    },
    lora: Array.isArray(input.lora) ? input.lora : [],
  }
}

function decode (b64) {
  const cleaned = String(b64).replace(/^data:[^;]+;base64,/, '')
  return Buffer.from(cleaned, 'base64')
}

function explain (error) {
  const text = String(error?.message || error)
  if (/远端/.test(text)) return error
  if (/diffusion compute failed|RAM graph capacity|out of memory|failed to allocate/i.test(text)) {
    return new Error(`显存/内存预算不足：这次的分辨率或放大倍数超出了本机上限。把「放大倍数」降到 1.25、分辨率降到 512–640，或在面板里把「显存上限」调小后重启服务。原始错误：${text}`)
  }
  return error
}

async function persist (store, buffers, spec, extra = {}) {
  const out = []
  await fsp.mkdir(store.galleryDir, { recursive: true })
  const base = stamp()
  for (const [index, buf] of buffers.entries()) {
    const name = `${base}-${spec.seed}${spec.batch > 1 ? `-${index + 1}` : ''}.png`
    const file = path.join(store.galleryDir, name)
    await fsp.writeFile(file, buf)
    const meta = {
      file,
      name,
      createdAt: new Date().toISOString(),
      prompt: spec.prompt,
      negativePrompt: spec.negativePrompt,
      width: spec.width,
      height: spec.height,
      steps: spec.steps,
      cfg: spec.cfg,
      sampler: spec.sampler,
      scheduler: spec.scheduler,
      seed: spec.seed + index,
      batch: spec.batch,
      strength: spec.initImage ? spec.strength : null,
      hires: spec.hires.enabled ? spec.hires : null,
      mode: spec.initImage ? 'img2img' : 'txt2img',
      ...extra,
    }
    await fsp.writeFile(file.replace(/\.png$/, '.json'), JSON.stringify(meta, null, 2))
    out.push(meta)
  }
  return out
}

/** Poll one native job to completion, reporting progress back to the caller. */
async function waitJob (server, jobId, timeoutMs, onProgress) {
  const deadline = server.deadline ?? Date.now() + timeoutMs
  let last = null
  while (Date.now() < deadline) {
    const job = await server.get(`/sdcpp/v1/jobs/${encodeURIComponent(jobId)}`, 20000)
    last = job
    if (onProgress) onProgress(job)
    if (job.status === 'completed') return job
    if (job.status === 'failed' || job.status === 'cancelled') {
      throw new Error(`生成失败：${job.error || job.status}`)
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(700, deadline - Date.now())))
  }
  throw new Error(`${server.deadline ? '远端' : ''}生成超时（${Math.round(timeoutMs / 1000)}s），最后状态 ${last?.status || 'unknown'}`)
}

/**
 * Run one generation and write the results into the gallery.
 * Returns { images: [meta…], seconds, mode }.
 */
export async function generate (store, server, input, options = {}) {
  const spec = normalizeSpec(input)
  if (!spec.prompt && !spec.initImage) throw new Error('prompt 不能为空')
  const started = Date.now()
  const timeoutMs = server.deadline ? store.settings.timeoutSec * 1000 : options.timeoutMs || 900000

  if (spec.initImage) {
    const body = {
      prompt: spec.prompt,
      negative_prompt: spec.negativePrompt,
      steps: spec.steps,
      cfg_scale: spec.cfg,
      width: spec.width,
      height: spec.height,
      seed: spec.seed,
      sampler_name: spec.sampler,
      scheduler: spec.scheduler,
      denoising_strength: spec.strength,
      init_images: [spec.initImage],
      batch_size: spec.batch,
      n_iter: 1,
      resize_mode: 0,
      send_images: true,
      save_images: false,
      ...(spec.maskImage ? { mask: spec.maskImage, inpainting_fill: 1, inpaint_full_res: true } : {}),
    }
    const res = await server.post('/sdapi/v1/img2img', body, timeoutMs).catch((error) => { throw explain(error) })
    const images = Array.isArray(res.images) ? res.images : []
    if (!images.length) throw new Error('服务返回了空结果')
    const metas = await persist(store, images.map(decode), spec, { seconds: (Date.now() - started) / 1000 })
    return { images: metas, seconds: (Date.now() - started) / 1000, mode: 'img2img' }
  }

  const body = {
    prompt: spec.prompt,
    negative_prompt: spec.negativePrompt,
    width: spec.width,
    height: spec.height,
    seed: spec.seed,
    batch_count: spec.batch,
    output_format: 'png',
    output_compression: 100,
    sample_params: {
      sample_steps: spec.steps,
      sample_method: spec.sampler,
      scheduler: spec.scheduler,
      guidance: { txt_cfg: spec.cfg },
    },
  }
  if (spec.lora.length) body.lora = spec.lora

  const submitted = await server.post('/sdcpp/v1/img_gen', body, 60000).catch((error) => { throw explain(error) })
  if (!submitted?.id) throw new Error(`提交失败：${JSON.stringify(submitted).slice(0, 300)}`)
  const job = await waitJob(server, submitted.id, timeoutMs, options.onProgress)
  let buffers = (job?.result?.images || []).map((item) => decode(item.b64_json || item.image || ''))
  if (!buffers.length) throw new Error('服务返回了空结果')

  // Hires fix is our own second pass: sd.cpp's built-in `hires` block was
  // measured to stall for over 600 s on a 512->1024 latent upscale here, while
  // a plain img2img pass at the target size costs one ordinary sampling run.
  let hiresInfo = null
  if (spec.hires.enabled) {
    const targetW = Math.round((spec.width * spec.hires.scale) / 8) * 8
    const targetH = Math.round((spec.height * spec.hires.scale) / 8) * 8
    const refined = []
    for (const [index, buf] of buffers.entries()) {
      if (options.onProgress) options.onProgress({ progress: { stage: `hires ${index + 1}/${buffers.length}`, completed: 0, total: spec.hires.steps } })
      const res = await server.post('/sdapi/v1/img2img', {
        prompt: spec.prompt,
        negative_prompt: spec.negativePrompt,
        steps: spec.hires.steps,
        cfg_scale: spec.cfg,
        width: targetW,
        height: targetH,
        seed: spec.seed + index,
        sampler_name: spec.sampler,
        scheduler: spec.scheduler,
        denoising_strength: spec.hires.denoisingStrength,
        init_images: [buf.toString('base64')],
        batch_size: 1,
        n_iter: 1,
        resize_mode: 0,
        send_images: true,
        save_images: false,
      }, timeoutMs).catch((error) => { throw explain(error) })
      const out = Array.isArray(res.images) && res.images[0]
      refined.push(out ? decode(out) : buf)
    }
    buffers = refined
    hiresInfo = { ...spec.hires, targetWidth: targetW, targetHeight: targetH }
  }

  const metas = await persist(store, buffers, spec, {
    seconds: (Date.now() - started) / 1000,
    jobId: submitted.id,
    hires: hiresInfo,
    width: hiresInfo ? hiresInfo.targetWidth : spec.width,
    height: hiresInfo ? hiresInfo.targetHeight : spec.height,
  })
  return { images: metas, seconds: (Date.now() - started) / 1000, mode: 'txt2img' }
}
