import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'))
const installed = path.resolve(process.argv[3] || path.join(root, 'dsh-plugin'))
for (const file of [path.join(root, 'dsh-plugin', 'package.json'), path.join(installed, 'package.json')]) {
  const bytes = await fs.readFile(file)
  assert(!bytes.subarray(0, 3).equals(Buffer.from([0xef, 0xbb, 0xbf])), `${file} starts with a UTF-8 BOM`)
  const manifest = JSON.parse(bytes.toString('utf8'))
  assert.equal(manifest.name, '@local/local-imagegen')
  console.log(`JSON.parse raw UTF-8 PASS: ${file}`)
}
