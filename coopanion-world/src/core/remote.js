export function connection ({ mode, remoteUrl, timeoutSec }) {
  if (!['local', 'remote'].includes(mode)) throw new Error('请选择本机或远端模式')
  timeoutSec = Number(timeoutSec)
  if (!Number.isInteger(timeoutSec) || timeoutSec < 1 || timeoutSec > 3600) throw new Error('超时必须是 1–3600 秒的整数')
  remoteUrl = String(remoteUrl ?? '').trim()
  if (remoteUrl || mode === 'remote') {
    let url
    try { url = new URL(remoteUrl) } catch {}
    if (!url || !/^https?:\/\/[^/]/i.test(remoteUrl) || /[\\?#\s]/.test(remoteUrl) || url.username || url.password) {
      throw new Error('请填写远端 sd-server 的 HTTP(S) 地址，不含账号、密码、查询参数或片段')
    }
    remoteUrl = url.href.replace(/\/+$/, '')
  }
  return { mode, remoteUrl, timeoutSec }
}

// One deadline covers submission, polling and any second pass.
export function remoteClient (settings, signal) {
  const { remoteUrl, timeoutSec } = connection({ ...settings, mode: 'remote' })
  const deadline = AbortSignal.timeout(timeoutSec * 1000)
  const requestSignal = signal ? AbortSignal.any([deadline, signal]) : deadline
  async function request (route, body) {
    let response, text
    try {
      response = await fetch(remoteUrl + route, {
        signal: requestSignal, redirect: 'manual',
        ...(body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
      })
      if (response.ok) text = await response.text()
      else await response.body?.cancel()
    } catch (error) {
      if (signal?.aborted) throw new Error('远端请求已取消')
      if (deadline.aborted || error.cause?.code === 'UND_ERR_CONNECT_TIMEOUT') throw new Error(`远端 sd-server 请求超时（配置 ${timeoutSec} 秒）`)
      throw new Error(`远端 sd-server 连接失败或已断开（${error.cause?.code || error.message}），请检查地址和网络`)
    }
    if (!response.ok) throw new Error(`远端 sd-server HTTP ${response.status}${response.status >= 300 && response.status < 400 ? '，禁止重定向' : ''}`)
    let result
    try { result = JSON.parse(text) } catch {}
    if (!result || typeof result !== 'object' || Array.isArray(result) || result.error) throw new Error('远端 sd-server 未返回有效结果，请检查服务地址和接口')
    return result
  }
  return { get: route => request(route), post: request }
}
