import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { pathToFileURL } from 'node:url'

const extension = path.resolve(process.argv[2])
if (!process.argv[2]) throw new Error('Usage: node tests/installed-coopanion-regression.mjs <installed-world-directory>')
const root = await fs.mkdtemp(path.join(os.tmpdir(), 'installed-coopanion-'))
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/7l8AAAAASUVORK5CYII='
const calls = []
const server = http.createServer(async (req, res) => {
  for await (const _ of req) {}
  calls.push(req.url)
  res.setHeader('content-type', 'application/json')
  if (req.url === '/sdapi/v1/options') return res.end('{}')
  if (req.url === '/sdapi/v1/img2img') return res.end(JSON.stringify({ images: [png] }))
  res.statusCode = 404
  res.end('{}')
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const remoteUrl = `http://127.0.0.1:${server.address().port}`
try {
  const { LocalImageWorld } = await import(pathToFileURL(path.join(extension, 'src', 'index.js')).href)
  const world = new LocalImageWorld({ dataDir: root, cfg: { mode: 'remote', remoteUrl, timeoutSec: 4 } })
  await world.start()
  await world.invoke('setup', 'set-connection', { mode: 'remote', remoteUrl, timeoutSec: 7 })
  const saved = await world.invoke('setup', 'state')
  assert.equal(saved.settings.mode, 'remote')
  assert.equal(saved.settings.remoteUrl, remoteUrl)
  assert.equal(saved.settings.timeoutSec, 7)
  assert.deepEqual(await world.invoke('setup', 'test-remote', { remoteUrl, timeoutSec: 7 }), { ok: true })

  const result = await world.tools()[1].handler({ mode: 'img', prompt: '   ', initImage: `data:image/png;base64,${png}` })
  assert.equal(result.failed, true)
  assert.match(result.text, /远端图生图需要填写提示词/)
  assert.equal(calls.includes('/sdapi/v1/img2img'), false)

  const inpaint = await world.tools()[1].handler({ mode: 'inpaint', prompt: '', initImage: `data:image/png;base64,${png}`, maskImage: `data:image/png;base64,${png}` })
  assert.equal(inpaint.failed, undefined, inpaint.text)
  assert(calls.includes('/sdapi/v1/img2img'))
  await world.stop()
  console.log('Installed Coopanion regression PASS: remote settings edit/save/test, blank remote img2img blocked before HTTP, blank inpaint remains allowed')
} finally {
  server.close()
  await fs.rm(root, { recursive: true, force: true })
}
