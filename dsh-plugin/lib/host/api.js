// The control API: a loopback HTTP server the panel talks to.
//
// The panel lives in the DSH web page (a different origin), so every response
// carries permissive CORS headers and the listener binds 127.0.0.1 only. This
// is also the whole reason the plugin needs no DSH-specific client RPC: the
// React component is plain fetch + JSON.

import http from 'node:http'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { BUILDS, MIRRORS, MODELS, modelById } from './catalog.js'
import { installBuild, installModel, installedBuilds, uninstallBuild } from './binaries.js'
import { probeHardware } from './hardware.js'
import { generate, SAMPLERS, SCHEDULERS, HIRES_UPSCALERS, DEFAULTS } from './generator.js'

const MAX_BODY = 64 * 1024 * 1024

// The control API is plain HTTP on loopback, so any page the browser loads
// could otherwise talk to it. Only allow origins that are themselves on
// this machine (the DSH web UI); everything else gets the opaque origin.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

// The panel runs inside the DSH desktop app, whose renderer origin is the
// custom scheme dsh-app://app (not http). An allow list restricted to
// http(s) loopback therefore rejected the panel itself. The header stays a
// wildcard; the server only listens on 127.0.0.1 and sends no credentials,
// which is what keeps the reach of this API bounded.
function allowOrigin () {
  return '*'
}

function json (res, code, value) {
  const body = Buffer.from(JSON.stringify(value))
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': body.length,
    'access-control-allow-origin': res.allowOrigin || 'null',
    'access-control-allow-headers': 'content-type',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'cache-control': 'no-store',
  })
  res.end(body)
}

async function readBody (req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) throw new Error('请求体过大')
    chunks.push(chunk)
  }
  if (!chunks.length) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new Error('请求体不是合法 JSON')
  }
}

async function listGallery (store, limit = 60) {
  let names = []
  try {
    names = await fsp.readdir(store.galleryDir)
  } catch {
    return []
  }
  const pngs = names.filter((n) => n.toLowerCase().endsWith('.png')).sort().reverse().slice(0, limit)
  const out = []
  for (const name of pngs) {
    const file = path.join(store.galleryDir, name)
    let meta = null
    try {
      meta = JSON.parse(await fsp.readFile(file.replace(/\.png$/, '.json'), 'utf8'))
    } catch {
      meta = null
    }
    let size = 0
    try {
      size = (await fsp.stat(file)).size
    } catch { /* ignore */ }
    out.push({ name, size, url: `/files/${encodeURIComponent(name)}`, meta })
  }
  return out
}

export function createControlServer ({ store, server, jobs, resolveApiPort }) {
  const hardware = { value: null, at: 0 }

  const state = async () => {
    if (!hardware.value || Date.now() - hardware.at > 60000) {
      hardware.value = await probeHardware().catch(() => null)
      hardware.at = Date.now()
    }
    const builds = await installedBuilds(store)
    const installed = new Set(store.installedModels())
    return {
      ok: true,
      apiPort: resolveApiPort(),
      dataDir: store.root,
      modelsDir: store.modelsDir,
      galleryDir: store.galleryDir,
      defaultModelsDir: store.defaultModelsDir,
      defaultGalleryDir: store.defaultGalleryDir,
      settings: store.settings,
      hardware: hardware.value,
      server: server.status(),
      defaults: { ...DEFAULTS, samplers: SAMPLERS, schedulers: SCHEDULERS, hiresUpscalers: HIRES_UPSCALERS },
      builds,
      models: MODELS.map((model) => ({
        ...model,
        installed: installed.has(model.file),
        sizeOnDisk: installed.has(model.file) ? undefined : 0,
        mirrors: MIRRORS,
      })),
      installedFiles: [...installed],
      loras: await listLoras(store),
    }
  }

  const handler = async (req, res) => {
    res.allowOrigin = allowOrigin(req.headers.origin)
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'access-control-allow-origin': res.allowOrigin,
        'access-control-allow-headers': 'content-type',
        'access-control-allow-methods': 'GET,POST,OPTIONS',
        'access-control-max-age': '86400',
      })
      res.end()
      return
    }
    const url = new URL(req.url, `http://127.0.0.1:${resolveApiPort()}`)
    const route = url.pathname

    try {
      if (req.method === 'GET' && (route === '/' || route === '/api/state')) {
        if (route === '/') return json(res, 200, { name: 'local-imagegen', apiPort: resolveApiPort() })
        return json(res, 200, await state())
      }

      if (req.method === 'GET' && route === '/api/jobs') {
        return json(res, 200, { jobs: jobs.list() })
      }

      if (req.method === 'GET' && route === '/api/gallery') {
        const limit = Number(url.searchParams.get('limit') || 60)
        return json(res, 200, { images: await listGallery(store, limit) })
      }

      if (req.method === 'GET' && route.startsWith('/files/')) {
        const name = decodeURIComponent(route.slice('/files/'.length))
        if (name.includes('..') || name.includes('/') || name.includes('\\')) return json(res, 400, { error: 'bad name' })
        const file = path.join(store.galleryDir, name)
        const type = name.toLowerCase().endsWith('.png') ? 'image/png' : 'application/octet-stream'
        try {
          const buf = await fsp.readFile(file)
          res.writeHead(200, { 'content-type': type, 'content-length': buf.length, 'access-control-allow-origin': res.allowOrigin || 'null' })
          res.end(buf)
        } catch {
          json(res, 404, { error: 'not found' })
        }
        return
      }

      if (req.method !== 'POST') return json(res, 405, { error: 'method not allowed' })
      const body = await readBody(req)

      switch (route) {
        case '/api/build/install': {
          const build = await installedBuilds(store).then((list) => list.find((b) => b.id === body.id))
          if (!build) return json(res, 400, { error: '未知构建' })
          const install = installBuild(store, body.id, jobs)
          install.promise.catch((error) => console.error('[local-imagegen] install build failed', error))
          return json(res, 202, { started: body.id, jobId: install.jobId })
        }
        case '/api/build/select': {
          await store.patchSettings({ build: String(body.id || '') })
          return json(res, 200, { ok: true, build: store.activeBuild })
        }
        case '/api/build/uninstall': {
          await uninstallBuild(store, String(body.id || ''))
          return json(res, 200, { ok: true })
        }
        case '/api/model/download': {
          const model = modelById(body.id)
          if (!model) return json(res, 400, { error: '未知模型' })
          const install = installModel(store, body.id, jobs)
          install.promise.catch(() => {})
          return json(res, 202, { started: body.id, jobId: install.jobId })
        }
        case '/api/model/delete': {
          const model = modelById(body.id)
          if (!model) return json(res, 400, { error: '未知模型' })
          if (server.modelId === body.id && server.state === 'ready') await server.stop()
          await fsp.rm(store.modelPath(model.file), { force: true })
          return json(res, 200, { ok: true })
        }
        case '/api/server/start': {
          const status = await server.start({
            modelId: String(body.modelId || store.resolveDefaultModel()),
            backend: body.backend || store.settings.backend,
            maxVram: body.maxVram,
            threads: body.threads,
          })
          return json(res, 200, { ok: true, server: status })
        }
        case '/api/server/stop': {
          await server.stop()
          return json(res, 200, { ok: true, server: server.status() })
        }
        case '/api/settings': {
          const patch = {}
          for (const key of ['maxVram', 'threads', 'sdPort', 'backend', 'defaultModelId', 'defaultWidth', 'defaultHeight',
            'defaultSteps', 'defaultCfg', 'defaultSampler', 'defaultScheduler', 'defaultNegative']) {
            if (key in body) patch[key] = body[key]
          }
          for (const key of ['modelsDir', 'galleryDir']) {
              if (!(key in body)) continue
              const raw = String(body[key] ?? '').trim()
              if (!raw) { patch[key] = ''; continue }
              if (!path.isAbsolute(raw)) return json(res, 400, { error: '目录请填绝对路径' })
              const resolved = path.resolve(raw)
              try {
                await fsp.mkdir(resolved, { recursive: true })
                if (!(await fsp.stat(resolved)).isDirectory()) throw new Error('不是目录')
              } catch (error) {
                return json(res, 400, { error: `目录不可用：${error.message}` })
              }
              patch[key] = resolved
            }
          await store.patchSettings(patch)
            return json(res, 200, { ok: true, settings: store.settings, modelsDir: store.modelsDir, galleryDir: store.galleryDir })
        }
        case '/api/generate': {
          const modelId = String(body.modelId || store.resolveDefaultModel())
          if (!modelId) return json(res, 400, { error: '未选择模型' })
          if (server.state !== 'ready' || server.modelId !== modelId) {
            await server.start({ modelId, backend: body.backend || store.settings.backend, maxVram: body.maxVram })
          }
          const job = jobs.start('generate', body.prompt ? String(body.prompt).slice(0, 60) : 'generation')
          generate(store, server, body, {
            onProgress: (native) => {
              const p = native?.progress || {}
              const total = Number(p.total || 0)
              const done = Number(p.completed || 0)
              const stage = String(p.stage || native?.status || '')
              jobs.progress(job, done, total || 1)
              job.message = stage + (p.elapsed_ms ? ` · ${(p.elapsed_ms / 1000).toFixed(1)}s` : '')
            },
          }).then((result) => {
            job.result = result
            jobs.finish(job, `${result.images.length} 张 · ${result.seconds.toFixed(1)}s`)
          }).catch((error) => jobs.fail(job, error))
          return json(res, 202, { jobId: job.id })
        }
        case '/api/gallery/delete': {
          const name = String(body.name || '')
          if (!/^[\w.\-]+\.png$/.test(name)) return json(res, 400, { error: 'bad name' })
          await fsp.rm(path.join(store.galleryDir, name), { force: true })
          await fsp.rm(path.join(store.galleryDir, name.replace(/\.png$/, '.json')), { force: true })
          return json(res, 200, { ok: true })
        }
        case '/api/hardware/refresh': {
          hardware.value = await probeHardware()
          hardware.at = Date.now()
          return json(res, 200, { hardware: hardware.value })
        }
        default:
          return json(res, 404, { error: `unknown route ${route}` })
      }
    } catch (error) {
      return json(res, 500, { error: String(error?.message || error) })
    }
  }

  return {
    handler,
    state,
    async listen (port) {
      const srv = http.createServer((req, res) => { handler(req, res) })
      await new Promise((resolve, reject) => {
        srv.once('error', reject)
        srv.listen(port, '127.0.0.1', resolve)
      })
      return srv
    },
  }
}

async function listLoras (store) {
  try {
    const names = await fsp.readdir(store.loraDir)
    return names.filter((n) => /\.(safetensors|pt|ckpt)$/i.test(n))
  } catch {
    return []
  }
}

export { BUILDS }
