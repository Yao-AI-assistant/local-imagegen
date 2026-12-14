// Snapshot the destination once per generation, including polling and hires passes.
export function connection ({ mode, remoteUrl, timeoutSec }) {
  if (!['local', 'remote'].includes(mode)) throw new Error('请选择本机或远端模式')
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 3600) throw new Error('超时请填 1–3600 的整数秒')
  if (typeof remoteUrl !== 'string') throw new Error('远端地址必须是 HTTP(S) URL')
  remoteUrl = remoteUrl.trim()
  if (remoteUrl || mode === 'remote') {
    let url
    try { url = new URL(remoteUrl) } catch { /* invalid */ }
    if (!url || !/^https?:\/\/[^/]/i.test(remoteUrl) || /[\\?#\s]/.test(remoteUrl) || url.username || url.password || !url.hostname) {
      throw new Error('请填写远端 sd-server 的 HTTP(S) 基础地址，不含账号、密码、查询参数或片段')
    }
    remoteUrl = url.href.replace(/\/+$/, '')
  }
  return { mode, remoteUrl, timeoutSec }
}

function remoteClient ({ remoteUrl, timeoutSec }) {
  const deadline = Date.now() + timeoutSec * 1000
  async function request (route, body) {
    const remaining = deadline - Date.now()
    const timeout = `远端 sd-server 请求超时（${timeoutSec} 秒），请检查网络或增加超时时间`
    if (remaining <= 0) throw new Error(timeout)
    const signal = AbortSignal.timeout(remaining)
    let res, text
    try {
      res = await fetch(remoteUrl + route, {
        signal, redirect: 'manual',
        ...(body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      })
      text = await res.text()
    } catch (error) {
      if (signal.aborted) throw new Error(timeout)
      throw new Error(`远端 sd-server 无法连接或连接中断（${error.cause?.code || error.message}），请检查地址、网络和服务状态`)
    }
    if (res.status >= 300 && res.status < 400) throw new Error(`远端返回 HTTP ${res.status} 重定向，请填写最终地址`)
    if (!res.ok) throw new Error(`远端 sd-server HTTP ${res.status}：${text.slice(0, 300)}`)
    let data
    try { data = JSON.parse(text) } catch { /* invalid */ }
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('远端未返回有效的 JSON 对象，请检查 sd-server 地址和版本')
    if (data.error) throw new Error(`远端 sd-server 报错：${String(data.error).slice(0, 300)}`)
    return data
  }
  return { get: (route) => request(route), post: request, deadline }
}

export async function testRemote (settings) {
  const config = connection({ ...settings, mode: 'remote' })
  const client = remoteClient({ ...config, timeoutSec: Math.min(config.timeoutSec, 10) })
  await client.get('/sdapi/v1/options')
  return { ok: true, remoteUrl: config.remoteUrl }
}

export async function generationServer (store, server, input) {
  const config = connection(store.settings)
  if (config.mode === 'remote') return remoteClient(config)
  const model = store.findModel(input.modelId || store.resolveDefaultModel())
  if (!model) throw new Error(`没有可用的本机模型，请将自备模型放入 ${store.modelsDir} 并选择模型`)
  if (server.state !== 'ready' || server.modelId !== model.id || server.modelFile !== model.path) {
    await server.start({ modelId: model.id, backend: input.backend || store.settings.backend, maxVram: input.maxVram })
  }
  return server
}
