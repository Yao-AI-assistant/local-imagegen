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
import { LEGACY_FILES } from './catalog.js'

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
  /** root: the directory this World owns (Coopanion passes its dataDir). */
  constructor (root) {
    this.pkgRoot = PKG_ROOT
    this.root = root
      ? path.resolve(root)
      : (writableDir(path.join(PKG_ROOT, 'data'))
          ? path.join(PKG_ROOT, 'data')
          : path.join(os.homedir(), '.cortico', 'local-imagegen'))
    this.settingsFile = path.join(this.root, 'settings.json')
    this.settings = { mode: 'local', remoteUrl: '', timeoutSec: 900, sdPort: 12345, maxVram: 6, backend: '', threads: 0, ...readJson(this.settingsFile, {}) }
    this.settings.dataDir = this.root
  }

  get binaryDir () { return path.join(this.root, 'bin') }
  // Optional overrides: keep a big model library or an existing picture
  // folder outside the data root. Blank means the default inside it.
  get modelsDir () {
    const override = String(this.settings.modelsDir || '').trim()
    if (override && path.isAbsolute(override)) return path.resolve(override)
    return this.defaultModelsDir
  }
  get legacyModelsDir () { return path.join(this.root, 'models') }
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

  async ensure (mode = this.settings.mode) {
    const dirs = mode === 'remote' ? [this.root, this.galleryDir] : [this.binaryDir, this.modelsDir, this.loraDir,
      this.galleryDir, this.logsDir, this.downloadsDir]
    for (const dir of dirs) {
      await fsp.mkdir(dir, { recursive: true })
    }
    if (!fs.existsSync(this.settingsFile)) await this.saveSettings()
  }

  async saveSettings () {
    await writeJson(this.settingsFile, this.settings)
  }

  async patchSettings (patch) {
    Object.assign(this.settings, patch)
    await this.saveSettings()
    return this.settings
  }

  // The active binary is a directory: <bin>/<build-id>/ containing sd-server.exe.
  get activeBuild () { return this.settings.build || '' }

  binaryPath (build = this.activeBuild) {
    if (!build) return null
    return path.join(this.binaryDir, build, process.platform === 'win32' ? 'sd-server.exe' : 'sd-server')
  }

  modelFiles () {
    const files = new Map()
    const dirs = this.modelsDir === this.defaultModelsDir ? [this.modelsDir, this.legacyModelsDir] : [this.modelsDir]
    for (const dir of dirs) {
      for (const file of weights(dir)) {
        if (!files.has(file)) files.set(file, path.join(dir, file))
      }
    }
    return files
  }

  modelPath (id) {
    const file = this.modelFiles().get(LEGACY_FILES.get(id) || id)
    if (!file) throw new Error('找不到底模，请将文件放到 ' + this.modelsDir)
    return file
  }

  resolveDefaultModel (files = this.installedModels()) {
    const id = this.settings.defaultModelId
    const file = LEGACY_FILES.get(id) || id
    return files.includes(file) ? file : files[0] || ''
  }

  installedModels () { return [...this.modelFiles().keys()] }
  installedLoras () { return weights(this.loraDir) }
}

function weights (dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(safetensors|gguf|ckpt)$/i.test(entry.name))
      .map(entry => entry.name).sort()
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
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
