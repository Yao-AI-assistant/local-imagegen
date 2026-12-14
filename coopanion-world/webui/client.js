/**
 * 本地生图 · 面板
 *
 * 三个面板：出图 / 运行时与模型 / 画廊。
 * 只用宿主给的 ctx：ctx.ui 建节点，ctx.invoke 调 World.invoke(method, args)。
 * 本机使用自备底模，远端使用服务端当前模型。
 */

const fmtBytes = (n) => {
  const v = Number(n) || 0
  if (v >= 1024 ** 3) return `${(v / 1024 ** 3).toFixed(2)} GB`
  if (v >= 1024 ** 2) return `${(v / 1024 ** 2).toFixed(1)} MB`
  return `${Math.max(1, Math.round(v / 1024))} KB`
}

const fmtSeconds = (s) => {
  const v = Math.max(0, Number(s) || 0)
  return v >= 60 ? `${Math.floor(v / 60)} 分 ${Math.round(v % 60)} 秒` : `${v.toFixed(1)} 秒`
}

/**
 * 端口显示：settings.json 里写的值才是下一次启动会用的；
 * 当前进程如果还在旧端口上跑，就一并写出来，省得两边对不上还以为是同一个数。
 */
function portText (s) {
  const wanted = s?.settings?.sdPort
  const live = s?.server?.port
  const running = s?.server?.state && s.server.state !== 'stopped' && s.server.state !== 'failed'
  if (running && live && wanted && live !== wanted) return `${wanted}（当前进程还在 ${live}）`
  return String(wanted ?? '')
}

function setMsg (node, text, bad) {
  node.textContent = text || ''
  node.className = bad ? 'msgline bad' : 'msgline'
}

function fillSelect (doc, select, items, selected) {
  while (select.firstChild) select.removeChild(select.firstChild)
  for (const item of items) {
    const option = doc.createElement('option')
    option.value = item.value
    option.textContent = item.label
    if (item.disabled) option.disabled = true
    select.appendChild(option)
  }
  if (selected && items.some((i) => i.value === selected)) select.value = selected
}

function field (ui, label, node) {
  const wrap = ui.field(label, node)
  return wrap
}

// ------------------------------------------------------- 出图

function mountDraw (ctx, root) {
  const ui = ctx.ui
  ctx.root.append(root)

  const draw = ui.h('div', 'li-draw')
  root.append(draw)
  const grid = ui.h('div', 'li-draw-layout')
  const form = ui.h('div', 'li-draw-card li-draw-form')
  const result = ui.h('div', 'li-draw-card li-draw-result')
  draw.append(grid)
  grid.append(form, result)

  const field = (caption, control, hint) => {
    const label = ui.h('label', 'li-draw-field')
    label.append(ui.h('span', 'li-draw-label', caption), control)
    if (hint) label.append(ui.h('small', 'li-draw-hint', hint))
    return label
  }
  const mode = ui.select({ options: [
    { value: 'txt', label: '文生图' },
    { value: 'img', label: '图生图' },
    { value: 'inpaint', label: '局部重绘' },
  ] })
  const prompt = ui.h('textarea')
  prompt.placeholder = '例如：雨夜的街角，一家亮着暖灯的书店'
  prompt.rows = 4
  const negative = ui.h('textarea')
  negative.placeholder = '例如：模糊、水印'
  negative.rows = 2
  form.append(ui.h('h3', 'li-draw-title', '生成设置'), field('生成模式', mode), field('提示词', prompt), field('负面提示词（可选）', negative))

  const initInput = ui.h('input')
  initInput.type = 'file'
  initInput.accept = 'image/png,image/jpeg,image/webp'
  const initWrap = field('参考图', initInput, 'PNG / JPEG / WebP，最多 5 MiB')
  const maskInput = ui.h('input')
  maskInput.type = 'file'
  maskInput.accept = 'image/png'
  const maskWrap = field('遮罩', maskInput, 'PNG，最多 5 MiB。白色重绘，黑色保留。')
  form.append(initWrap, maskWrap)

  const params = ui.h('div', 'li-draw-params')
  const num = (caption, value, min, max, step = 1) => {
    const input = ui.h('input')
    Object.assign(input, { type: 'number', min, max, step, value })
    const label = field(caption, input)
    params.append(label)
    return { input, label }
  }
  const { input: width } = num('宽度 (px)', 512, 64, 2048)
  const { input: height } = num('高度 (px)', 768, 64, 2048)
  const { input: steps } = num('采样步数', 22, 1, 150)
  const { input: cfg } = num('提示词权重 (CFG)', 7, 1, 30, 'any')
  const { input: strength, label: strengthWrap } = num('重绘幅度', 0.35, 0.05, 1, 'any')
  const bar = ui.h('div', 'li-draw-buttons')
  const runBtn = ui.button('开始出图', { variant: 'primary', onClick: () => start() })
  const stopBtn = ui.button('停止服务', { size: 'sm', onClick: () => stopServer() })
  const target = ui.h('div', 'li-note', '正在读取出图位置…')
  stopBtn.hidden = true
  runBtn.disabled = true
  let destination
  async function readTarget () {
    const state = await ctx.invoke('state')
    const value = state.mode === 'remote' ? '远端 ' + state.remoteUrl + ' · 将发送提示词和所选图片' : '本机 · ' + (state.modelId || '请先配置底模')
    stopBtn.hidden = state.mode !== 'local'
    target.textContent = value
    const changed = destination && destination !== value
    destination = value
    if (changed) throw new Error('出图位置或模型已改变，请核对后重新提交')
  }
  form.prepend(target)
  bar.append(runBtn, stopBtn)
  form.append(params, bar)

  const head = ui.h('div', 'li-draw-head')
  const statePill = ui.pill('空闲')
  head.append(ui.h('h3', 'li-draw-title', '结果预览'), statePill)
  const preview = ui.h('div', 'li-draw-preview')
  const empty = ui.h('div', 'li-draw-empty', '生成的图片会显示在这里')
  preview.append(empty)
  const msg = ui.msgline('')
  msg.setAttribute('role', 'status')
  result.append(head, preview, msg)

  function syncMode () {
    const v = mode.value
    initWrap.hidden = v === 'txt'
    maskWrap.hidden = v !== 'inpaint'
    strengthWrap.hidden = v === 'txt'
  }
  mode.addEventListener('change', syncMode)
  syncMode()
  function numberOf (node, fallback) {
    if (node.value === '') return fallback
    return Math.min(Number(node.max), Math.max(Number(node.min), Number(node.value)))
  }
  let busy = false
  const setBusy = (value) => { busy = value; runBtn.disabled = value }

  function readImage (input) {
    const file = input.files && input.files[0]
    if (!file) return Promise.resolve('')
    if (file.size > 5 * 1024 * 1024) return Promise.reject(new Error('图片超过 5MB，先压一下'))
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = () => reject(new Error('读文件失败'))
      reader.readAsDataURL(file)
    })
  }

  async function start () {
    if (busy) return
    setBusy(true)
    let submitted = false
    try {
      const v = mode.value
      const body = {
        mode: v,
        prompt: prompt.value.trim(),
        ...(negative.value.trim() ? { negativePrompt: negative.value.trim() } : {}),
        width: numberOf(width, 512), height: numberOf(height, 768),
        steps: numberOf(steps, 22), cfg: numberOf(cfg, 7),
      }
      if (v === 'txt' && !body.prompt) throw new Error('先写一句提示词')
      if (v !== 'txt') {
        body.initImage = await readImage(initInput)
        if (!body.initImage) throw new Error('先选参考图')
        body.strength = numberOf(strength, 0.35)
      }
      if (v === 'inpaint') {
        body.maskImage = await readImage(maskInput)
        if (!body.maskImage) throw new Error('先选遮罩图')
      }
      await readTarget()
      if (v === 'img' && destination.startsWith('远端 ') && !body.prompt) throw new Error('远端图生图需要填写提示词')
      await ctx.invoke('start', [body])
      submitted = true
      shown = ''
      preview.replaceChildren(empty)
      empty.textContent = '正在生成，稍等一下…'
      setMsg(msg, '已提交…')
      await poll()
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    } finally {
      if (!submitted || !polling) setBusy(false)
    }
  }

  async function stopServer () {
    try {
      const result = await ctx.invoke('stop', [])
      if (!result.ok) throw new Error(result.message)
      setMsg(msg, '服务已停')
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  let polling = false
  let shown = ''
  async function poll () {
    if (polling) return
    polling = true
    let previewRetries = 0
    try {
      for (;;) {
        const r = await ctx.invoke('run', [])
        if (!r || r.state === 'idle') break
        const running = r.state === 'running'
        const failed = r.state === 'failed'
        const stopped = r.state === 'stopped'
        if (running) setBusy(true)
        statePill.textContent = running ? '生成中' : failed ? '失败' : stopped ? '已停止' : '完成'
        if (r.message) setMsg(msg, r.message, failed)
        if (r.preview && r.preview !== shown) {
          const img = ui.h('img')
          img.alt = '本地生图结果'
          img.src = r.preview
          shown = r.preview
          preview.replaceChildren(img)
        }
        if (!running && !(r.state === 'done' && !r.preview && previewRetries++ < 2)) {
          empty.textContent = failed ? '这次没有生成图片' : stopped ? '生成已停止' : '预览不可用，可到画廊查看'
          break
        }
        if (!draw.isConnected) break
        await new Promise((resolve) => setTimeout(resolve, running ? 1200 : 350))
        if (!draw.isConnected) break
      }
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    } finally { polling = false; setBusy(false) }
  }

  readTarget().then(poll).catch(error => setMsg(msg, error.message, true))
}
// ------------------------------------------------------- 运行时与模型

function mountSetup (ctx, root) {
  const ui = ctx.ui
  ctx.root.append(root)
  root.classList.add('li-setup')

  const head = ui.h('div', 'li-head')
  head.append(ui.h('h3', null, '运行时与模型'), ui.pill('读取中'))
  const statePill = head.lastChild
  root.append(head)

  const msg = ui.msgline('')
  root.append(msg)

  const mode = ui.select({ options: [{ value: 'local', label: '本机' }, { value: 'remote', label: '远端 sd-server' }] })
  const address = ui.h('input')
  Object.assign(address, { type: 'url', placeholder: 'http://<server-host>:12345', className: 'li-num li-draw-control' })
  const timeout = ui.h('input')
  Object.assign(timeout, { type: 'number', min: 1, max: 3600, step: 1, className: 'li-num li-draw-control' })
  const remoteBox = ui.h('div', 'li-remote')
  remoteBox.append(field(ui, '服务地址', address), ui.h('div', 'li-note', '提示词、参考图和遮罩会发送到这个地址。仅连接可信服务，模型由远端管理。'))
  const test = ui.button('测试连接', { onClick: () => connect(true) })
  const save = ui.button('保存连接', { variant: 'primary', onClick: () => connect(false) })
  const actions = ui.actions()
  actions.append(test, save)
  root.append(field(ui, '出图位置', mode), remoteBox, field(ui, '生成超时（秒）', timeout), actions)
  let initialized = false
  function updateMode () {
    remoteBox.hidden = test.hidden = mode.value !== 'remote'
  }
  mode.addEventListener('change', updateMode)
  async function connect (testing) {
    const arg = { mode: mode.value, remoteUrl: address.value.trim(), timeoutSec: Number(timeout.value) }
    if (arg.mode === 'local') arg.remoteUrl = ''
    save.disabled = test.disabled = true
    setMsg(msg, testing ? '正在连接…' : '正在保存…')
    try {
      await ctx.invoke(testing ? 'test-remote' : 'set-connection', [arg])
      setMsg(msg, testing ? '已连通 ' + arg.remoteUrl + '，保存连接后生效' : '连接已保存')
      if (!testing) await refresh()
    } catch (error) {
      setMsg(msg, error.message || String(error), true)
    } finally { save.disabled = test.disabled = false }
  }

  const storage = ui.kv([
    { k: '数据目录', v: '' },
    { k: '本机底模目录', v: '' },
    { k: '出图目录', v: '' },
    { k: 'LoRA 目录', v: '' },
  ])
  root.append(storage)

  /* ---------------- 运行时 ---------------- */
  const buildHead = ui.h('div', 'sectionhead')
  buildHead.append(ui.h('h4', null, '运行时（sd.cpp）'), ui.h('div', 'sectiondesc', '选一个设备；安装按钮会从 GitHub 官方 release 下对应构建。'))
  root.append(buildHead)

  const builds = ui.table({ head: ['运行时', '设备', '状态', ''] })
  root.append(builds.el)

  /* ---------------- 设备 ---------------- */
  const deviceRow = ui.actions()
  const deviceLabel = ui.h('span', 'li-label', '出图设备')
  const device = ui.select({ options: [], onChange: () => setDevice() })
  deviceRow.append(deviceLabel, device)
  root.append(deviceRow)

  /* ---------------- 模型 ---------------- */
  const modelHead = ui.h('div', 'sectionhead')
  modelHead.append(ui.h('h4', null, '自备底模与 LoRA'), ui.h('div', 'sectiondesc', '将可信的 .safetensors、.ckpt 或 .gguf 文件分别放入底模和 LoRA 目录。旧 models/ 中的底模仍可用。'))
  const models = ui.table({ head: ['底模文件', ''] })
  const loras = ui.h('div', 'li-note')
  const rescan = ui.button('重新扫描', { onClick: () => refresh() })
  root.append(modelHead, rescan, models.el, loras)

  /* ---------------- 高级 ---------------- */
  const advanced = ui.h('details', 'li-advanced')
  const summary = ui.h('summary', null, '高级')
  const advBody = ui.h('div', 'li-advbody')
  advanced.append(summary, advBody)
  root.append(advanced)

  const jobs = new Map()

  function track (jobId, label) {
    if (!jobId) return
    const progress = ui.progress({ label, value: 0, max: 100, format: (v, max) => `${Math.round((v / max) * 100)}%` })
    const text = ui.h('div', 'li-note', label)
    const wrap = ui.h('div', 'li-job')
    wrap.append(text, progress.el)
    advBody.prepend(wrap)
    jobs.set(jobId, { progress, wrap, text, label })
  }

  async function pollJobs () {
    if (!jobs.size) return
    for (const [id, entry] of [...jobs]) {
      let job = null
      try {
        job = await ctx.invoke('job', [{ id }])
      } catch {
        continue
      }
      if (!job) continue
      const received = Number(job.received) || 0
      const total = Number(job.total) || 0
      entry.progress.setValue(total ? (received / total) * 100 : 0, 100)
      if (total) entry.text.textContent = `${entry.label} · ${fmtBytes(received)} / ${fmtBytes(total)}`
      if (job.state === 'done') {
        jobs.delete(id)
        entry.progress.setValue(100, 100)
        entry.text.textContent = `${entry.label} · 完成`
        await refresh()
      } else if (job.state === 'failed') {
        jobs.delete(id)
        entry.wrap.remove()
        setMsg(msg, `${entry.label} 失败：${job.error || '未知原因'}`, true)
      }
    }
  }

  async function installBuild (id) {
    try {
      const result = await ctx.invoke('install-build', [{ id }])
      track(result?.jobId, `安装 ${id}`)
      setMsg(msg, '开始下载运行时…')
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function useBuild (id) {
    try {
      await ctx.invoke('set-build', [{ id }])
      await refresh()
      setMsg(msg, `已切到 ${id}（下次出图用这个）`)
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function removeBuild (id) {
    try {
      await ctx.invoke('uninstall-build', [{ id }])
      await refresh()
      setMsg(msg, `已删除 ${id}`)
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function setModel (id) {
    try {
      await ctx.invoke('set-default-model', [{ id }])
      await refresh()
      setMsg(msg, `默认模型改成 ${id}`)
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function setDevice () {
    try {
      await ctx.invoke('set-backend', [{ id: device.value }])
      setMsg(msg, device.value === 'auto' ? '设备：自动（按运行时决定）' : `设备：${device.value}`)
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function refresh () {
    let s = null
    try {
      s = await ctx.invoke('state')
    } catch (error) {
      statePill.textContent = '没连上'
      setMsg(msg, error?.message || String(error), true)
      return
    }
    if (!initialized) {
      initialized = true
      mode.value = s.settings.mode
      address.value = s.settings.remoteUrl
      timeout.value = s.settings.timeoutSec
      updateMode()
    }
    const remote = s.settings.mode === 'remote'
    statePill.textContent = remote ? '远端 · ' + ({ ready: '已连接', failed: '失败' }[s.server.state] || '未测试') : '本机 · ' + (s.settings.build || '没有运行时')
    statePill.className = (remote ? s.server.state === 'ready' : s.settings.build) ? 'pill on' : 'pill off'
    for (const el of [buildHead, builds.el, deviceRow, modelHead, models.el, loras, advanced, rescan]) el.hidden = remote

    const rows = storage.querySelectorAll('td')
    if (rows.length >= 8) {
      rows[1].textContent = s.dataDir
      rows[3].textContent = s.modelsDir
      rows[5].textContent = s.galleryDir
      rows[7].textContent = s.loraDir
    }

    builds.clear()
    for (const b of s.builds || []) {
      const pill = ui.pill(b.active ? '使用中' : b.installed ? '已安装' : '未安装', b.active ? 'on' : b.installed ? '' : 'off')
      const actions = ui.h('div', 'rowbar')
      if (!b.installed) {
        actions.append(ui.button('安装', { size: 'sm', onClick: () => installBuild(b.id) }))
      } else {
        if (!b.active) actions.append(ui.button('用这个', { size: 'sm', onClick: () => useBuild(b.id) }))
        actions.append(ui.button('删除', { size: 'sm', variant: 'danger', onClick: () => removeBuild(b.id) }))
      }
      const cell = ui.h('div', 'li-build')
      cell.append(ui.h('strong', null, b.label))
      if (b.note) cell.append(ui.h('div', 'li-note', b.note))
      builds.addRow([cell, b.accel, pill, actions])
    }    if (!(s.builds || []).length) builds.clear('还没有装运行时')


    const deviceOptions = [
      { value: 'auto', label: '自动（跟着运行时）' },
      { value: 'vulkan', label: 'Vulkan' },
      { value: 'cpu', label: 'CPU' },
      { value: 'cuda', label: 'CUDA（NVIDIA）' },
      { value: 'gpu', label: 'GPU（预留，暂不可用）', disabled: true },
    ]
    const currentDevice = s.settings.backend || 'auto'
    fillSelect(ctx.root.ownerDocument, device, deviceOptions, currentDevice)

    models.clear()
    for (const m of s.models) {
      const action = s.settings.defaultModelId === m.id ? ui.pill('默认', 'on') : ui.button('设为默认', { size: 'sm', onClick: () => setModel(m.id) })
      models.addRow([m.name, action])
    }
    if (!s.models.length) models.clear('请把底模放入 ' + s.modelsDir)
    loras.textContent = 'LoRA · ' + (s.loras.join('、') || '未发现文件')

    advBody.textContent = ''
    advBody.append(ui.kv([
      { k: 'sd-server 端口', v: portText(s) },
      { k: '显存上限', v: s.settings.maxVram ? `${s.settings.maxVram} GB` : '自动' },
      { k: 'CPU 线程', v: s.settings.threads ? String(s.settings.threads) : '自动' },
      { k: '服务状态', v: `${s.server.state}${s.server.modelName ? ' · ' + s.server.modelName : ''}` },
    ]))
  }

  refresh()
  if (ctx.interval) {
    ctx.interval(pollJobs, 1200)
    ctx.interval(refresh, 15000)
  }
}

// ---------------------------------------------------------------- 画廊

function mountGallery (ctx, root) {
  const ui = ctx.ui
  ctx.root.append(root)

  const head = ui.h('div', 'li-head')
  head.append(ui.h('h3', null, '画廊'), ui.pill('—'))
  const statePill = head.lastChild
  root.append(head)

  const bar = ui.actions()
  bar.append(ui.button('刷新', { size: 'sm', onClick: () => load() }))
  root.append(bar)

  const msg = ui.msgline('')
  root.append(msg)

  const grid = ui.h('div', 'li-gridimgs')
  root.append(grid)

  async function open (name) {
    try {
      const image = await ctx.invoke('image', [{ name }])
      ui.lightbox(image.dataUrl, name)
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
    }
  }

  async function load () {
    let items = []
    try {
      items = await ctx.invoke('list', [{ limit: 48 }])
    } catch (error) {
      setMsg(msg, error?.message || String(error), true)
      return
    }
    statePill.textContent = `${items.length} 张`
    statePill.className = 'pill'
    grid.textContent = ''
    if (!items.length) {
      grid.append(ui.placeholder('这个目录里还没有图'))
      return
    }
    for (const item of items) {
      const card = ui.h('div', 'li-card')
      card.addEventListener('click', () => open(item.name))
      const cap = ui.h('div', 'li-cap', item.name)
      const sub = ui.h('div', 'li-note', `${fmtBytes(item.size)}${item.meta?.prompt ? ' · ' + String(item.meta.prompt).slice(0, 60) : ''}`)
      card.append(cap, sub)
      grid.append(card)
    }
  }

  load()
}

/** 每个面板自己建一个容器再挂到 ctx.root —— 宿主给的 ctx.root 不能 append 到自己。 */
const panel = (ctx) => ctx.ui.h('div', 'li-panel')

export default {
  panels: {
    draw: { mount: (ctx) => mountDraw(ctx, panel(ctx)) },
    setup: { mount: (ctx) => mountSetup(ctx, panel(ctx)) },
    gallery: { mount: (ctx) => mountGallery(ctx, panel(ctx)) },
  },
}
