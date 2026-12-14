// The control API: a loopback HTTP server the panel talks to.
//
// The DSH web panel and desktop renderer use a loopback control API.

import http from 'node:http'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { BUILDS, buildById } from './catalog.js'
import { connection, generationServer, testRemote } from './connection.js'
import { installBuild, installedBuilds, uninstallBuild } from './binaries.js'
import { probeHardware } from './hardware.js'
import { generate, SAMPLERS, SCHEDULERS, HIRES_UPSCALERS, DEFAULTS } from './generator.js'

const MAX_BODY = 64 * 1024 * 1024

// The control API is plain HTTP on loopback, so any page the browser loads
// could otherwise talk to it. Only allow origins that are themselves on
// this machine (the DSH web UI); everything else gets the opaque origin.
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]'])

function allowOrigin (origin) {
  if (!origin || origin === 'dsh-app://app') return origin || 'null'
  try {
    const url = new URL(origin)
    if (['http:', 'https:'].includes(url.protocol) && LOOPBACK_HOSTS.has(url.hostname)) return origin
  } catch { /* reject malformed origins */ }
  return ''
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
    if (store.settings.mode === 'local' && (!hardware.value || Date.now() - hardware.at > 60000)) {
      hardware.value = await probeHardware().catch(() => null)
      hardware.at = Date.now()
    }
    const builds = await installedBuilds(store)
    const remote = store.settings.mode !== 'local'
    const models = remote ? [] : store.models()
    return {
      ok: true,
      apiPort: resolveApiPort(),
      dataDir: store.root,
      modelsDir: store.modelsDir,
      galleryDir: store.galleryDir,
      defaultModelsDir: store.defaultModelsDir,
      defaultGalleryDir: store.defaultGalleryDir,
      settings: store.settings,
      hardware: remote ? null : hardware.value,
      server: remote ? { state: 'remote', remoteUrl: store.settings.remoteUrl } : server.status(),
      defaults: { ...DEFAULTS, samplers: SAMPLERS, schedulers: SCHEDULERS, hiresUpscalers: HIRES_UPSCALERS },
      builds,
      models,
      installedFiles: models.map((m) => m.file),
      loraDir: store.loraDir,
      loras: remote ? [] : store.loras(),
    }
  }

  const handler = async (req, res) => {
    res.allowOrigin = allowOrigin(req.headers.origin)
    if (!res.allowOrigin) return json(res, 403, { error: '仅限本机面板' })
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
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json(res, 400, { error: '需要 JSON 对象' })
      if (store.settings.mode !== 'local' && (route.startsWith('/api/build/') || route === '/api/server/start' || route === '/api/server/stop')) {
        return json(res, 409, { error: '远端模式不能管理本机服务或运行时' })
      }
      if ((route === '/api/build/select' && body.id || route === '/api/build/uninstall') && !buildById(body.id)) {
        return json(res, 400, { error: '未知构建' })
      }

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
        case '/api/model/download':
        case '/api/model/delete':
          return json(res, 410, { error: '已关闭模型下载和删除，请自行管理 checkpoints/ 与 loras/ 中的文件' })
        case '/api/server/test': {
          try { return json(res, 200, await testRemote({ ...store.settings, ...body })) } catch (error) {
            return json(res, 400, { error: error.message })
          }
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
          if (body.mode === 'remote' && store.settings.mode === 'local' && server.child) {
            return json(res, 409, { error: '请先停止本机服务，再切换到远端模式' })
          }
          const patch = {}
          if (['mode', 'remoteUrl', 'timeoutSec'].some((key) => key in body)) {
            try { Object.assign(patch, connection({ ...store.settings, ...body })) } catch (error) {
              return json(res, 400, { error: error.message })
            }
          }
          if ('sdPort' in body && (!Number.isInteger(body.sdPort) || body.sdPort < 1 || body.sdPort > 65535)) {
            return json(res, 400, { error: '本机端口无效' })
          }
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
          if (body.expectedMode && (body.expectedMode !== store.settings.mode || (body.expectedMode === 'remote' && body.expectedUrl !== store.settings.remoteUrl))) {
            return json(res, 409, { error: '生图服务已变更，请刷新并核对地址后重新生成' })
          }
          let target
          try { target = await generationServer(store, server, body) } catch (error) {
            return json(res, 400, { error: error.message })
          }
          const job = jobs.start('generate', body.prompt ? String(body.prompt).slice(0, 60) : 'generation')
          generate(store, target, body, {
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

export { BUILDS }
