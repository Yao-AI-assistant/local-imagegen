// Pinned digest prevents corruption or source substitution; it does not establish licensing or publisher identity.
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, link, rm } from 'node:fs/promises'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import path from 'node:path'

export async function downloadVerified({url, target, sha256, size, signal, onProgress = () => {}}) {
  if (!/^[a-f0-9]{64}$/.test(sha256) || !Number.isSafeInteger(size) || size <= 0) throw new Error('A pinned SHA-256 and exact size are required')
  const u = new URL(url); if (u.protocol !== 'https:' || u.username || u.password) throw new Error('HTTPS URL without credentials required')
  await mkdir(path.dirname(target), {recursive:true})
  const temporary = path.join(path.dirname(target), `.local-imagegen-${randomUUID()}.part`)
  let bytes = 0; const hash = createHash('sha256'); const deadline = AbortSignal.timeout(3600000); const combined = signal ? AbortSignal.any([signal, deadline]) : deadline
  try {
    let current=u, res;
    for(let redirects=0;redirects<=5;redirects++){
      res=await fetch(current,{signal:combined,redirect:'manual',headers:{'Accept-Encoding':'identity'}});
      if(![301,302,303,307,308].includes(res.status)) break;
      const location=res.headers.get('location');if(!location || redirects===5) throw new Error('Invalid or excessive redirect');
      const next=new URL(location,current);if(next.protocol!=='https:' || next.username || next.password) throw new Error('Unsafe download redirect');
      await res.body?.cancel();current=next;
    }
    if (res.status !== 200 || !res.body) throw new Error(`Unexpected download response ${res.status}`)
    const encoding=res.headers.get('content-encoding');if(encoding && encoding.toLowerCase()!=='identity') throw new Error('Unexpected content encoding')
    const declared = res.headers.get('content-length'); if (declared !== null && Number(declared) !== size) throw new Error('Unexpected content length')
    const checker = new Transform({transform(chunk, encoding, cb){ bytes += chunk.length; if(bytes > size) return cb(new Error('Download exceeds expected size')); hash.update(chunk); onProgress(bytes,size); cb(null, chunk) }})
    await pipeline(Readable.fromWeb(res.body),checker,createWriteStream(temporary,{flags:'wx',mode:0o600}),{signal:combined})
    if(bytes !== size || hash.digest('hex') !== sha256) throw new Error('Download integrity mismatch')
    // Hard link is exclusive: existing models are never overwritten; temp is on same filesystem.
    await link(temporary,target)
    return {bytes,sha256}
  } finally { await rm(temporary,{force:true}) }
}
