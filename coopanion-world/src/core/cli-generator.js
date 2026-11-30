// Experimental no-listener CPU backend; wired into staging hosts only.
// Threat model: relies on private OS temp ACLs; no protection from same user/admin.
import { spawn } from 'node:child_process'
import { mkdtemp, writeFile, readFile, rm, access, mkdir, stat } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import { modelById } from './catalog.js'
import { normalizeSpec } from './generator.js'

export async function generateCli (store, input, { modelId, timeoutMs = 900000 } = {}) {
  const model = modelById(modelId); if (!model) throw Error('Unknown model')
  const serverExe = store.binaryPath(); if (!serverExe) throw Error('No valid runtime build')
  const exe = path.join(path.dirname(serverExe), process.platform === 'win32' ? 'sd-cli.exe' : 'sd-cli')
  const modelFile = store.modelPath(model.file); try { await access(exe) } catch { throw Error('CPU runtime not found: install a trusted sd-cli in the default runtime directory or configure an existing runtime directory') }; try { await access(modelFile) } catch { throw Error('Selected model is not installed: download it or set a models directory containing it') }
  // Experimental backend is CPU-only until GPU selection is validated.
  if (store.settings.backend && store.settings.backend !== 'cpu') throw Error('Experimental CLI backend currently supports CPU only')
  if (!Number.isFinite(timeoutMs) || timeoutMs < 1 || timeoutMs > 3600000) throw Error('Invalid timeout')
  // Check raw inputs too: normalization intentionally drops short images.
  if (input.initImage || input.maskImage) throw Error('Experimental CLI supports text-to-image single output only')
  const spec = normalizeSpec(input); if (!spec.prompt) throw Error('Prompt required')
  if (spec.prompt.length > 32768 || spec.negativePrompt.length > 32768) throw Error('Prompt too long')
  if (spec.batch !== 1 || spec.hires.enabled || spec.lora.length || spec.initImage || spec.maskImage) throw Error('Experimental CLI supports text-to-image single output only')
  const dir = await mkdtemp(path.join(os.tmpdir(), 'local-imagegen-cli-')); let child
  try {
    const prompt = path.join(dir, 'prompt.txt'), negative = path.join(dir, 'negative.txt'), out = path.join(dir, 'image.png')
    await writeFile(prompt, spec.prompt, { mode: 0o600, flag: 'wx' }); await writeFile(negative, spec.negativePrompt, { mode: 0o600, flag: 'wx' })
    const args = ['-m', modelFile, '--prompt-file', prompt, '--negative-prompt-file', negative, '-W', String(spec.width), '-H', String(spec.height), '--steps', String(spec.steps), '--cfg-scale', String(spec.cfg), '-s', String(spec.seed), '--sampling-method', spec.sampler, '--scheduler', spec.scheduler, '--disable-image-metadata', '--log-level', 'error', '-o', out]
    const threads = Number(store.settings.threads); if (Number.isInteger(threads) && threads > 0 && threads <= 1024) args.push('-t', String(threads))
    args.push('--backend', 'cpu')
    const started = Date.now()
    child = spawn(exe, args, { cwd: path.dirname(exe), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''; child.stderr.on('data', data => { if (err.length < 2048) err += data.toString().slice(0, 2048 - err.length) })
    await new Promise((resolve, reject) => { let expired = false; const timer = setTimeout(() => { expired = true; child.kill() }, timeoutMs); child.once('error', e => { clearTimeout(timer); reject(e) }); child.once('close', code => { clearTimeout(timer); if (expired) reject(Error('CLI generation timed out')); else if (code !== 0) reject(Error('CLI exited with code ' + code)); else resolve() }) })
    const outputStat = await stat(out); if (!outputStat.isFile() || outputStat.size > 64 * 1024 * 1024) throw Error('Invalid or oversized output')
    const bytes = await readFile(out); if (bytes.length < 8 || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) throw Error('Invalid output PNG')
    await mkdir(store.galleryDir, { recursive: true }); const name = `${Date.now()}-${randomUUID()}.png`, file = path.join(store.galleryDir, name)
    await writeFile(file, bytes, { flag: 'wx', mode: 0o600 })
    const meta = { file, name, createdAt: new Date().toISOString(), prompt: spec.prompt, negativePrompt: spec.negativePrompt, width: spec.width, height: spec.height, steps: spec.steps, cfg: spec.cfg, sampler: spec.sampler, scheduler: spec.scheduler, seed: spec.seed, mode: 'txt2img' }
    try { await writeFile(file.replace(/\.png$/, '.json'), JSON.stringify(meta, null, 2), { flag: 'wx', mode: 0o600 }) } catch (e) { await rm(file, { force: true }); throw e }
    return { images: [meta], seconds: (Date.now() - started) / 1000, mode: 'txt2img' }
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 }) }
}