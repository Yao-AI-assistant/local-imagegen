// Storage layout, settings and small fs helpers for local-imagegen.
//
// Everything the plugin owns lives under one data root so a single directory
// can be copied to move a whole installation (models are the big part).
// Order of preference for that root:
//   1. an explicit `settings.json` value (dataDir)
//   2. <package>/data  -- keeps the checkout self-contained and portable, which
//      is what a developer and a "copy the folder to another PC" user expects
//   3. ~/.dsh/local-imagegen -- used when the package directory is read-only
//      (a registry install inside a profile's node_modules store).

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
// Preserve existing defaults and tool calls without a downloadable catalog.
const legacyIds = new Map([
  ['Anything-v5.0-PRT.safetensors', 'anything-v5'],
  ['Chilloutmix-non-ema-fp16.safetensors', 'chilloutmix'],
  ['AbsoluteReality_1.8.1_pruned.safetensors', 'absolute-reality'],
  ['QteaMix-fp16.safetensors', 'qteamix'],
  ['CuteYukiMix-v4.0.safetensors', 'cuteyukimix'],
  ['v1-5-pruned-emaonly.safetensors', 'sd15-base'],
])

function files (dir, pattern) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && pattern.test(entry.name)).map((entry) => entry.name).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

export const PKG_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

function writableDir (dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    const probe = path.join(dir, `.w-${process.pid}`)
    fs.writeFileSync(probe, '')
    fs.unlinkSync(probe)
    return true
  } catch {
    return false
  }
}

function readJson (file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

export async function writeJson (file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true })
  const tmp = `${file}.${process.pid}.tmp`
  await fsp.writeFile(tmp, JSON.stringify(value, null, 2))
  await fsp.rename(tmp, file)
}

export class Store {
  constructor (pkgRoot = PKG_ROOT) {
    this.pkgRoot = pkgRoot
    this.bootSettingsFile = path.join(pkgRoot, 'data', 'settings.json')
    const seeded = readJson(this.bootSettingsFile, {})
    this.root = seeded.dataDir && seeded.dataDir.trim()
      ? path.resolve(seeded.dataDir)
      : (writableDir(path.join(pkgRoot, 'data'))
          ? path.join(pkgRoot, 'data')
          : path.join(os.homedir(), '.dsh', 'local-imagegen'))
    this.settingsFile = path.join(this.root, 'settings.json')
    this.settings = { mode: 'local', remoteUrl: '', timeoutSec: 900, sdPort: 12345, maxVram: 6, backend: '', threads: 0, ...seeded, ...readJson(this.settingsFile, {}) }
    delete this.settings.dataDir
    this.settings.dataDir = this.root
  }

  get binaryDir () { return path.join(this.root, 'bin') }
  // Optional overrides: keep a big model library or an existing picture
  // folder outside the data root. Blank means the default inside it.
  get modelsDir () {
    const override = String(this.settings.modelsDir || '').trim()
    return override && path.isAbsolute(override) ? path.resolve(override) : this.defaultModelsDir
  }
  get loraDir () { return path.join(this.root, 'loras') }
  get galleryDir () {
    const override = String(this.settings.galleryDir || '').trim()
    return override && path.isAbsolute(override) ? path.resolve(override) : path.join(this.root, 'gallery')
  }
  get defaultModelsDir () { return path.join(this.root, 'checkpoints') }
  get defaultGalleryDir () { return path.join(this.root, 'gallery') }
  get logsDir () { return path.join(this.root, 'logs') }
  get cacheDir () { return path.join(this.root, 'cache') }
  get downloadsDir () { return path.join(this.cacheDir, 'downloads') }

  async ensure () {
    for (const dir of [this.binaryDir, this.modelsDir, this.loraDir,
      this.galleryDir, this.logsDir, this.downloadsDir]) {
      await fsp.mkdir(dir, { recursive: true })
    }
    if (!fs.existsSync(this.settingsFile)) await this.saveSettings()
  }

  async saveSettings () {
    await writeJson(this.settingsFile, this.settings)
  }

  async patchSettings (patch) {
    const next = { ...this.settings, ...patch }
    await writeJson(this.settingsFile, next)
    this.settings = next
    return this.settings
  }

  // The active binary is a directory: <bin>/<build-id>/ containing sd-server.exe.
  get activeBuild () { return this.settings.build || '' }

  binaryPath (build = this.activeBuild) {
    if (!build) return null
    return path.join(this.binaryDir, build, process.platform === 'win32' ? 'sd-server.exe' : 'sd-server')
  }

  models () {
    const dirs = [this.modelsDir]
    if (this.modelsDir === this.defaultModelsDir) dirs.push(path.join(this.root, 'models'))
    const found = new Map()
    for (const dir of dirs) {
      for (const file of files(dir, /\.(safetensors|ckpt|gguf)$/i)) {
        if (!found.has(file)) found.set(file, {
          id: legacyIds.get(file) || file, file, name: file, installed: true, path: path.join(dir, file),
        })
      }
    }
    return [...found.values()]
  }

  findModel (id) { return this.models().find((m) => m.id === id || m.file === id) }
  modelPath (file) { return this.findModel(file)?.path || path.join(this.modelsDir, path.basename(file)) }
  installedModels () { return this.models().map((m) => m.file) }
  loras () { return files(this.loraDir, /\.(safetensors|ckpt|gguf|pt)$/i) }

  resolveDefaultModel () {
    const models = this.models()
    const id = this.settings.defaultModelId
    return (models.find((m) => m.id === id || m.file === id) || models[0])?.id || ''
  }
}

export async function fileSize (file) {
  try {
    return (await fsp.stat(file)).size
  } catch {
    return 0
  }
}

export async function moveInto (tmpFile, finalFile) {
  await fsp.mkdir(path.dirname(finalFile), { recursive: true })
  await fsp.rm(finalFile, { force: true })
  await fsp.rename(tmpFile, finalFile)
}
