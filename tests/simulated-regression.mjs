import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import http from 'node:http'
import { Store as DshStore } from '../dsh-plugin/lib/host/store.js'
import { Jobs as DshJobs } from '../dsh-plugin/lib/host/downloader.js'
import { SdServer as DshSdServer } from '../dsh-plugin/lib/host/supervisor.js'
import { createControlServer } from '../dsh-plugin/lib/host/api.js'
import { generationServer } from '../dsh-plugin/lib/host/connection.js'
import { LocalImageWorld } from '../coopanion-world/src/index.js'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7l8AAAAASUVORK5CYII='
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'local-imagegen-verify-'))
const calls = []
const remote = http.createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : null
  calls.push({ method: req.method, url: req.url, body })
  res.setHeader('content-type', 'application/json')
  if (req.url === '/sdapi/v1/options') return res.end('{}')
  if (req.url === '/slow') return setTimeout(() => res.end('{}'), 5000)
  if (req.url === '/sdcpp/v1/img_gen') return res.end('{"id":"job-1"}')
  if (req.url === '/sdcpp/v1/jobs/job-1') return res.end(JSON.stringify({ status: 'completed', result: { images: [{ b64_json: png }] } }))
  if (req.url === '/sdapi/v1/img2img') return res.end(JSON.stringify({ images: [png] }))
  res.statusCode = 404; res.end('{"error":"route missing"}')
})
await new Promise(resolve => remote.listen(0, '127.0.0.1', resolve))
const address = `http://127.0.0.1:${remote.address().port}`
const fakeLocal = { child: null, state: 'stopped', start: async () => { throw Error('local start must not run') }, stop: async () => { throw Error('local stop must not run') }, status: () => ({ state: 'stopped' }), progress: async () => ({}) }
try {
  const legacy = path.join(tmp, 'legacy-dsh')
  await fs.mkdir(path.join(legacy, 'data', 'models'), { recursive: true })
  await fs.writeFile(path.join(legacy, 'data', 'settings.json'), JSON.stringify({ defaultModelId: 'anything-v5' }))
  await fs.writeFile(path.join(legacy, 'data', 'models', 'Anything-v5.0-PRT.safetensors'), 'old')
  const ds = new DshStore(legacy)
  assert.equal(ds.settings.mode, 'local')
  assert(ds.models().some(m => m.id === 'anything-v5' && m.file === 'Anything-v5.0-PRT.safetensors'))
  await ds.ensure()
  const dj = new DshJobs()
  const api = createControlServer({ store: ds, server: fakeLocal, jobs: dj, resolveApiPort: () => 0 })
  const hs = await api.listen(0)
  const dshUrl = `http://127.0.0.1:${hs.address().port}`
  const post = async (url, route, body) => { const r = await fetch(url + route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }); return [r.status, await r.json()] }
  assert.equal((await post(dshUrl, '/api/server/test', { mode: 'remote', remoteUrl: address, timeoutSec: 4 }))[0], 200)
  fakeLocal.child = {}
  assert.equal((await post(dshUrl, '/api/settings', { mode: 'remote', remoteUrl: address, timeoutSec: 4 }))[0], 409)
  fakeLocal.child = null
  assert.equal((await post(dshUrl, '/api/settings', { mode: 'remote', remoteUrl: address, timeoutSec: 4 }))[0], 200)
  assert.equal((await post(dshUrl, '/api/server/start', {}))[0], 409)
  assert.equal((await post(dshUrl, '/api/server/stop', {}))[0], 409)
  assert.equal((await post(dshUrl, '/api/model/download', {}))[0], 410)
  for (const input of [{ prompt: 'test prompt' }, { prompt: 'inpaint', initImage: png, maskImage: png }]) {
    const [code, data] = await post(dshUrl, '/api/generate', input)
    assert.equal(code, 202)
    let job
    for (let i = 0; i < 100; i++) { await new Promise(r => setTimeout(r, 10)); job = dj.get(data.jobId); if (job?.state !== 'running') break }
    assert.equal(job.state, 'done', job.error)
  }
  const dead = await new Promise(resolve => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(`http://127.0.0.1:${p}`)) }) })
  const [deadCode, deadBody] = await post(dshUrl, '/api/server/test', { mode: 'remote', remoteUrl: dead, timeoutSec: 2 })
  assert.equal(deadCode, 400)
  assert.match(deadBody.error, /ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout/i)
  ds.settings.timeoutSec = 1
  await assert.rejects((await generationServer(ds, fakeLocal, { prompt: 'timeout' })).get('/slow'), /timeout|超时/)
  await new Promise(resolve => hs.close(resolve))

  const legacyWorldDir = path.join(tmp, 'legacy-world')
  await fs.mkdir(path.join(legacyWorldDir, 'local-imagegen', 'models'), { recursive: true })
  await fs.writeFile(path.join(legacyWorldDir, 'local-imagegen', 'settings.json'), JSON.stringify({ defaultModelId: 'anything-v5' }))
  await fs.writeFile(path.join(legacyWorldDir, 'local-imagegen', 'models', 'Anything-v5.0-PRT.safetensors'), 'old')
  const oldWorld = new LocalImageWorld({ dataDir: legacyWorldDir })
  await oldWorld.start()
  const oldState = await oldWorld.invoke('setup', 'state')
  assert.equal(oldState.settings.mode, 'local')
  assert(oldState.models.some(m => m.id === 'Anything-v5.0-PRT.safetensors'))
  await oldWorld.stop()

  const world = new LocalImageWorld({ dataDir: path.join(tmp, 'world'), cfg: { mode: 'remote', remoteUrl: address, timeoutSec: 4 } })
  await world.start()
  const state = await world.invoke('setup', 'state')
  assert.equal(state.settings.mode, 'remote')
  assert.deepEqual(await world.invoke('setup', 'test-remote', { remoteUrl: address, timeoutSec: 4 }), { ok: true })
  await world.invoke('setup', 'set-connection', { mode: 'remote', remoteUrl: address, timeoutSec: 4 })
  const savedConnection = await world.invoke('setup', 'state')
  assert.equal(savedConnection.settings.remoteUrl, address)
  assert.equal(savedConnection.settings.timeoutSec, 4)
  assert.deepEqual(await world.invoke('setup', 'test-remote', { remoteUrl: address, timeoutSec: 4 }), { ok: true })
  assert.equal((await world.invoke('draw', 'stop')).ok, false)
  await assert.rejects(world.invoke('setup', 'install-model', { id: 'anything-v5' }))
  await assert.rejects((await import('../coopanion-world/src/core/remote.js')).remoteClient({ mode: 'remote', remoteUrl: address, timeoutSec: 1 }).get('/slow'), /timeout|超时/)
  const beforeEmptyImg = calls.filter(c => c.url === '/sdapi/v1/img2img').length
  const emptyImg = await world.tools()[1].handler({ initImage: png, prompt: '' })
  assert.equal(emptyImg.failed, true)
  assert.match(emptyImg.text, /提示词/)
  assert.equal(calls.filter(c => c.url === '/sdapi/v1/img2img').length, beforeEmptyImg)
  const emptyInpaint = await world.tools()[1].handler({ initImage: png, maskImage: png, prompt: '' })
  assert.equal(emptyInpaint.failed, undefined, emptyInpaint.text)
  for (const input of [{ prompt: 'test prompt' }, { prompt: 'inpaint', initImage: png, maskImage: png }]) {
    const out = await world.tools()[1].handler(input)
    assert(!out.failed, out.text)
    assert.equal(out.blobs.length, 1)
  }
  await world.stop()
  assert(calls.some(c => c.url === '/sdcpp/v1/img_gen'))
  assert(calls.some(c => c.url === '/sdapi/v1/img2img' && c.body?.mask === png))
  assert.equal(calls.some(c => c.url === '/sdcpp/v1/img_gen' && c.method === 'GET'), false)

  await assert.rejects((await import('../coopanion-world/src/core/remote.js')).remoteClient({ mode: 'remote', remoteUrl: dead, timeoutSec: 2 }).get('/sdapi/v1/options'), /ECONNREFUSED|ECONNRESET|ETIMEDOUT|timeout/i)
  console.log('SIMULATED regression PASS: legacy config/models, remote connectivity, refusal of local start/stop, disabled model download, txt2img, img2img+mask, disconnect error')
} finally {
  remote.close()
  await fs.rm(tmp, { recursive: true, force: true })
}
