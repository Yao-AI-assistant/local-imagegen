// Resumable downloads, zip extraction and a tiny job registry the panel polls.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'

const exec = promisify(execFile)

export class Jobs {
  constructor () {
    this.items = new Map()
    this.seq = 0
  }

  start (kind, label, extra = {}) {
    const id = `${kind}-${++this.seq}`
    const job = {
      id,
      kind,
      label,
      state: 'running',
      received: 0,
      total: 0,
      percent: 0,
      message: '',
      error: '',
      startedAt: Date.now(),
      finishedAt: 0,
      ...extra,
    }
    this.items.set(id, job)
    return job
  }

  progress (job, received, total) {
    job.received = received
    if (total > 0) job.total = total
    job.percent = job.total > 0 ? Math.min(100, Math.round((received / job.total) * 1000) / 10) : 0
  }

  finish (job, message = '') {
    job.state = 'done'
    job.percent = 100
    job.message = message
    job.finishedAt = Date.now()
    return job
  }

  fail (job, error) {
    job.state = 'failed'
    job.error = String(error?.message || error)
    job.finishedAt = Date.now()
    return job
  }

  get (id) { return this.items.get(id) || null }

  list () {
    const all = [...this.items.values()].sort((a, b) => b.startedAt - a.startedAt)
    // Keep the last 40 finished entries so the panel stays readable.
    return all.slice(0, 40)
  }

  prune () {
    const finished = [...this.items.values()]
      .filter((j) => j.state !== 'running')
      .sort((a, b) => b.finishedAt - a.finishedAt)
    for (const job of finished.slice(20)) this.items.delete(job.id)
  }
}

async function fetchOnce (url, { startOffset, onProgress, signal }) {
  const headers = { 'User-Agent': 'local-imagegen/0.1' }
  if (startOffset > 0) headers.Range = `bytes=${startOffset}-`
  const res = await fetch(url, { headers, redirect: 'follow', signal })
  if (!res.ok && res.status !== 206) {
    throw Object.assign(new Error(`HTTP ${res.status} for ${url}`), { status: res.status })
  }
  const lenHeader = Number(res.headers.get('content-length') || 0)
  const rangeHeader = res.headers.get('content-range') || ''
  const rangedTotal = rangeHeader.includes('/') ? Number(rangeHeader.split('/').pop()) : 0
  const total = rangedTotal || (lenHeader > 0 ? lenHeader + startOffset : 0)
  if (!res.body) throw new Error('empty response body')
  return { res, total }
}

/**
 * Download `url` to `dest`, resuming a previous `.part` when the server allows
 * range requests. `mirrors` are tried in order for non-2xx responses and
 * network errors, so a mirror outage degrades to the next source.
 */
export async function downloadFile (url, dest, opts = {}) {
  const { onProgress, signal, expected = 0, job } = opts
  const part = `${dest}.part`
  await fsp.mkdir(path.dirname(dest), { recursive: true })

  let have = 0
  try {
    have = (await fsp.stat(part)).size
  } catch {
    have = 0
  }
  if (have > 0 && expected > 0 && have >= expected) {
    await fsp.rm(dest, { force: true })
    await fsp.rename(part, dest)
    return { bytes: have }
  }

  const { res, total } = await fetchOnce(url, { startOffset: have, onProgress, signal })
  const mode = have > 0 && res.status === 206 ? 'a' : 'w'
  if (mode === 'w') have = 0

  const out = fs.createWriteStream(part, { flags: mode })
  let received = have
  try {
    for await (const chunk of Readable.fromWeb(res.body)) {
      received += chunk.length
      if (!out.write(chunk)) {
        await new Promise((resolve) => out.once('drain', resolve))
      }
      if (onProgress) onProgress(received, total)
      if (job) job.received = received
    }
  } finally {
    await new Promise((resolve) => out.end(resolve))
  }

  const finalSize = (await fsp.stat(part)).size
  const want = total || expected
  if (want > 0 && finalSize !== want) {
    throw new Error(`size mismatch: got ${finalSize}, expected ${want}`)
  }
  await fsp.rm(dest, { force: true })
  await fsp.rename(part, dest)
  return { bytes: finalSize }
}

/** Try every mirror until one returns a complete file. */
export async function downloadWithMirrors (urls, dest, opts = {}) {
  let lastError = null
  for (const url of urls) {
    try {
      return await downloadFile(url, dest, opts)
    } catch (error) {
      lastError = error
      if (opts.signal?.aborted) throw error
      // A size mismatch means the mirror sent something truncated; drop it so
      // the next attempt starts clean instead of resuming a bad partial file.
      if (/size mismatch/.test(String(error.message))) {
        await fsp.rm(`${dest}.part`, { force: true })
      }
    }
  }
  throw lastError || new Error('no mirror available')
}

/** Extract a zip without adding a dependency; tar (Windows 10+/macOS) first. */
export async function extractZip (zipFile, destDir) {
  await fsp.mkdir(destDir, { recursive: true })
  const attempts = process.platform === 'win32'
    ? [
        ['C:/Windows/System32/tar.exe', ['-xf', zipFile, '-C', destDir]],
        ['tar', ['-xf', zipFile, '-C', destDir]],
        ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
          `Expand-Archive -LiteralPath '${zipFile.replace(/'/g, "''")}' -DestinationPath '${destDir.replace(/'/g, "''")}' -Force`]],
      ]
    : [
        ['unzip', ['-oq', zipFile, '-d', destDir]],
        ['tar', ['-xf', zipFile, '-C', destDir]],
      ]
  let lastError = null
  for (const [cmd, args] of attempts) {
    try {
      await exec(cmd, args, { windowsHide: true, maxBuffer: 8 * 1024 * 1024 })
      return destDir
    } catch (error) {
      lastError = error
    }
  }
  throw new Error(`cannot extract ${path.basename(zipFile)}: ${lastError?.message || 'no extractor'}`)
}

/** Find a file anywhere under dir (release zips nest one top-level folder). */
export async function findFile (dir, baseName) {
  const wanted = baseName.toLowerCase()
  const stack = [dir]
  while (stack.length) {
    const cur = stack.pop()
    let entries = []
    try {
      entries = await fsp.readdir(cur, { withFileTypes: true })
    } catch {
      continue
    }
    for (const entry of entries) {
      const full = path.join(cur, entry.name)
      if (entry.isDirectory()) stack.push(full)
      else if (entry.name.toLowerCase() === wanted) return full
    }
  }
  return null
}
