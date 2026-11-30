// Installing and locating the stable-diffusion.cpp runtime builds.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { BUILDS, buildById, buildUrl, MIRRORS, modelUrl, modelById } from './catalog.js'
import { downloadWithMirrors, extractZip, findFile } from './downloader.js'

const SERVER_EXE = process.platform === 'win32' ? 'sd-server.exe' : 'sd-server'

// One install per target at a time. A second click on the panel button (or an
// agent tool call while a download is already running) joins the running job
// instead of opening another stream into the same `.part` file.
// installOnce returns { jobId, promise } synchronously; every runner creates its
// job as its first statement, so jobId is filled in before the first await.
const activeInstalls = new Map()

function installOnce (key, run) {
  const running = activeInstalls.get(key)
  if (running) return running
  const entry = { jobId: '', promise: null }
  entry.promise = run(entry).finally(() => { activeInstalls.delete(key) })
  activeInstalls.set(key, entry)
  return entry
}

export async function installedBuilds (store) {
  const out = []
  for (const build of BUILDS) {
    const exe = store.binaryPath(build.id)
    let ok = false
    try {
      await fsp.access(exe)
      ok = true
    } catch {
      ok = false
    }
    out.push({
      ...build,
      installed: ok,
      active: store.activeBuild === build.id,
      dir: path.join(store.binaryDir, build.id),
    })
  }
  return out
}

/** Download + unpack one build. Returns { jobId, promise } for the running job. */
export function installBuild (store, buildId, jobs, signal) {
  return installOnce(`build:${buildId}`, async (entry) => {
    const build = buildById(buildId)
    if (!build) throw new Error(`unknown build: ${buildId}`)
    const job = jobs.start('binary', `runtime ${build.label}`, { buildId: build.id })
    entry.jobId = job.id
    try {
      const target = path.join(store.binaryDir, build.id)
      const staging = `${target}.tmp`
      await fsp.rm(staging, { recursive: true, force: true })
      await fsp.mkdir(staging, { recursive: true })

      const assets = [{ name: build.asset, size: build.sizeHint }]
      if (build.runtime) assets.push({ name: build.runtime, size: build.runtimeSizeHint })

      for (const [index, asset] of assets.entries()) {
        const zip = path.join(store.downloadsDir, asset.name)
        job.message = `下载 ${asset.name}`
        jobs.progress(job, 0, asset.size || 0)
        await downloadWithMirrors([buildUrl(asset.name)], zip, {
          signal,
          expected: asset.size || 0,
          job,
          onProgress: (received, total) => jobs.progress(job, received, total),
        })
        job.message = `解包 ${asset.name}`
        await extractZip(zip, index === 0 ? staging : path.join(staging, 'runtime'))
        await fsp.rm(zip, { force: true })
      }

      const exe = await findFile(staging, SERVER_EXE)
      if (!exe) throw new Error(`释放出的文件中找不到 ${SERVER_EXE}`)
      // Flatten: keep the directory that actually contains the executables.
      const flat = path.dirname(exe)
      await fsp.rm(target, { recursive: true, force: true })
      if (flat === staging) await fsp.rename(staging, target)
      else {
        await fsp.mkdir(target, { recursive: true })
        for (const entryName of await fsp.readdir(flat)) {
          await fsp.rename(path.join(flat, entryName), path.join(target, entryName))
        }
        await fsp.rm(staging, { recursive: true, force: true })
      }

      // Only make this build the active one when nothing usable is selected yet;
      // installing an extra runtime must not silently downgrade a working setup.
      const current = store.settings.build
      if (!current || !(await findFile(path.join(store.binaryDir, current), SERVER_EXE))) {
        await store.patchSettings({ build: build.id })
      }
      jobs.finish(job, `${build.label} 已就绪`)
      return { build: build.id, dir: target }
    } catch (error) {
      jobs.fail(job, error)
      throw error
    }
  })
}

/** Download one checkpoint into models/. Returns { jobId, promise }. */
export function installModel (store, modelId, jobs, signal) {
  return installOnce(`model:${modelId}`, async (entry) => {
    const model = modelById(modelId)
    if (!model) throw new Error(`unknown model: ${modelId}`)
    const dest = store.modelPath(model.file)
    const job = jobs.start('model', model.name, { modelId: model.id })
    entry.jobId = job.id
    try {
      try {
        const size = (await fsp.stat(dest)).size
        if (size > 1e8) {
          jobs.finish(job, '文件已存在')
          return { modelId, file: dest, bytes: size, skipped: true }
        }
      } catch {
        // not there yet
      }
      const urls = MIRRORS.map((mirror) => modelUrl(model, mirror))
      await downloadWithMirrors(urls, dest, {
        signal,
        expected: model.sizeHint,
        job,
        onProgress: (received, total) => jobs.progress(job, received, total),
      })
      const bytes = (await fsp.stat(dest)).size
      if (model.sizeHint > 0 && bytes < model.sizeHint * 0.97) {
        throw new Error(`文件偏小（${bytes} < ${model.sizeHint}），可能被截断`)
      }
      jobs.finish(job, `${model.name} ${(bytes / 1e9).toFixed(2)} GB`)
      return { modelId, file: dest, bytes }
    } catch (error) {
      jobs.fail(job, error)
      throw error
    }
  })
}

export async function uninstallBuild (store, buildId) {
  const dir = path.join(store.binaryDir, buildId)
  await fsp.rm(dir, { recursive: true, force: true })
  if (store.activeBuild === buildId) {
    const rest = fs.existsSync(path.join(store.binaryDir, buildId, SERVER_EXE))
    await store.patchSettings({ build: rest ? buildId : '' })
  }
}
