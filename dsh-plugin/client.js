// Panel half of local-imagegen: one settings section, no iframe, no borrowed
// UI primitives. Everything talks to the host's loopback control API over
// plain fetch, because that boundary is plain HTTP and survives version changes.

window.__ModuleLoader__.load({
  id: '@local/local-imagegen',
  factory (require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useRef, useCallback, useMemo } = React

    const SECTION_ID = 'local-imagegen'
    const PORT_BASE = 31234
    const PORT_TRIES = 20

    /* ---------------------------------------------------------------- styles */

    const CSS = `
.li-root { display:flex; flex-direction:column; gap:14px; font-size:13px; line-height:1.5;
  color:var(--dsw-alias-text-primary,inherit); }
.li-card { border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.28)); border-radius:10px;
  padding:12px 14px; display:flex; flex-direction:column; gap:10px;
  background:var(--dsw-alias-bg-secondary,transparent); }
.li-row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
.li-row-between { display:flex; gap:8px; align-items:center; justify-content:space-between; flex-wrap:wrap; }
.li-title { font-weight:600; font-size:13px; display:flex; align-items:center; gap:8px; }
.li-sub { font-size:12px; opacity:.68; }
.li-mono { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11.5px; word-break:break-all; }
.li-chip { font-size:11px; padding:1px 7px; border-radius:999px; border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.35)); opacity:.9; }
.li-chip-ok { color:#12a150; border-color:rgba(18,161,80,.45); }
.li-chip-warn { color:#c08a00; border-color:rgba(192,138,0,.45); }
.li-chip-bad { color:#d4380d; border-color:rgba(212,56,13,.45); }
.li-btn { font:inherit; font-size:12px; padding:4px 10px; border-radius:7px; cursor:pointer;
  border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.35));
  background:var(--dsw-alias-bg-primary,transparent); color:inherit; }
.li-btn:hover:not(:disabled) { background:var(--dsw-alias-bg-hover,rgba(127,127,127,.12)); }
.li-btn:disabled { opacity:.45; cursor:default; }
.li-btn-primary { background:var(--dsw-alias-accent-primary,#4f6ef7); border-color:transparent; color:#fff; font-weight:600; }
.li-btn-danger { color:#d4380d; }
.li-input, .li-select, .li-textarea { font:inherit; font-size:12px; padding:5px 8px; border-radius:7px;
  border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.35));
  background:var(--dsw-alias-bg-primary,rgba(127,127,127,.055)); color:var(--dsw-alias-text-primary,inherit); box-sizing:border-box; }
.li-input:focus-visible, .li-select:focus-visible, .li-textarea:focus-visible { outline:2px solid var(--dsw-alias-accent-primary,#4f6ef7); outline-offset:1px; }
.li-textarea { width:100%; min-height:64px; resize:vertical; font-family:inherit; }
.li-input-num { width:76px; }
.li-field { display:flex; flex-direction:column; gap:4px; }
.li-field > span { font-size:11.5px; opacity:.72; }
.li-grid { display:grid; gap:10px; grid-template-columns:repeat(auto-fit,minmax(150px,1fr)); }
.li-model { display:flex; gap:10px; align-items:center; justify-content:space-between;
  padding:6px 0; border-bottom:1px dashed var(--dsw-alias-border-secondary,rgba(127,127,127,.22)); }
.li-model:last-child { border-bottom:none; }
.li-gallery { display:grid; gap:8px; grid-template-columns:repeat(auto-fill,minmax(104px,1fr)); }
.li-thumb { position:relative; border-radius:8px; overflow:hidden; aspect-ratio:1/1;
  border:1px solid var(--dsw-alias-border-secondary,rgba(127,127,127,.25)); cursor:pointer; }
.li-thumb img { width:100%; height:100%; object-fit:cover; display:block; }
.li-thumb-del { position:absolute; top:3px; right:3px; width:18px; height:18px; border-radius:50%;
  border:none; cursor:pointer; font-size:11px; line-height:1; background:rgba(0,0,0,.55); color:#fff; }
.li-progress { height:6px; border-radius:999px; overflow:hidden;
  background:var(--dsw-alias-bg-hover,rgba(127,127,127,.2)); }
.li-progress > i { display:block; height:100%; background:var(--dsw-alias-accent-primary,#4f6ef7); transition:width .3s; }
.li-preview { display:block; align-self:center; margin:0 auto; width:auto; height:auto;
  max-width:100%; max-height:calc(100vh - 210px); object-fit:contain; border-radius:8px; }
.li-log { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:11px; max-height:130px;
  overflow:auto; white-space:pre-wrap; opacity:.72; }
.li-warn { font-size:12px; color:#c08a00; }
.li-err { font-size:12px; color:#d4380d; white-space:pre-wrap; }
`

    function useStyles () {
      useEffect(() => {
        const id = 'local-imagegen-style'
        if (document.getElementById(id)) return
        const el = document.createElement('style')
        el.id = id
        el.textContent = CSS
        document.head.appendChild(el)
      }, [])
    }

    /* ------------------------------------------------------------- host API */

    let cachedBase = ''

    async function resolveBase () {
      if (cachedBase) return cachedBase
      for (let i = 0; i < PORT_TRIES; i += 1) {
        const base = `http://127.0.0.1:${PORT_BASE + i}`
        try {
          const res = await fetch(`${base}/`, { signal: AbortSignal.timeout(700) })
          const body = await res.json()
          if (body?.name === 'local-imagegen') {
            cachedBase = base
            return base
          }
        } catch { /* try next port */ }
      }
      throw new Error('没找到 local-imagegen 控制接口（插件宿主未运行？）')
    }

    async function api (path, body) {
      const base = await resolveBase()
      const init = body === undefined
        ? { signal: AbortSignal.timeout(30000) }
        : {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(120000),
          }
      const res = await fetch(base + path, init)
      const text = await res.text()
      let parsed = null
      try { parsed = text ? JSON.parse(text) : null } catch { parsed = { raw: text } }
      if (!res.ok) throw new Error(parsed?.error || `HTTP ${res.status}`)
      return parsed
    }

    function absoluteUrl (path) {
      return cachedBase ? cachedBase + path : path
    }

    /* ---------------------------------------------------------- small parts */

    function Field ({ label, children }) {
      return h('label', { className: 'li-field' }, h('span', null, label), children)
    }

    function Chip ({ children, tone }) {
      return h('span', { className: `li-chip${tone ? ` li-chip-${tone}` : ''}` }, children)
    }

    function formatGB (bytes) {
      if (!bytes) return ''
      return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`
    }

    function formatSize (w, hgt) {
      return w && hgt ? `${w}×${hgt}` : ''
    }

    function formatBytes (bytes) {
      const n = Number(bytes || 0)
      if (!n) return ''
      if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`
      if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`
      return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`
    }

    // One download job as the panel shows it: an explicit state, a percentage
    // only when the server reported a total (resumable downloads can start at
    // an unknown size), the transferred bytes, and the error when it failed.
    function DownloadStatus ({ job }) {
      if (!job) return null
      const measurable = Number(job.total) > 0
      const pct = measurable ? Math.max(0, Math.min(100, Math.round(job.percent || 0))) : null
      const size = measurable
        ? `${formatBytes(job.received)} / ${formatBytes(job.total)}`
        : formatBytes(job.received)
      const line = job.state === 'running'
        ? `下载中${pct !== null ? ` ${pct}%` : ''}${size ? ` · ${size}` : ''}${job.message ? ` · ${job.message}` : ''}`
        : job.state === 'done'
          ? `已下载${job.message ? ` · ${job.message}` : size ? ` · ${size}` : ''}`
          : `下载失败`
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4, marginTop: 2 } },
        h('div', { className: job.state === 'failed' ? 'li-err' : 'li-sub' }, line),
        job.state === 'running' && pct !== null
          ? h('div', { className: 'li-progress' }, h('i', { style: { width: `${pct}%` } }))
          : null,
        job.state === 'failed' && job.error ? h('div', { className: 'li-err' }, job.error) : null)
    }

    /* ------------------------------------------------------------- the panel */

    function Panel () {
      useStyles()
      const [state, setState] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState('')
      const [job, setJob] = useState(null)
      const [gallery, setGallery] = useState([])
      const [viewer, setViewer] = useState(null)
      const [jobList, setJobList] = useState([])
      const [connectionForm, setConnectionForm] = useState({ mode: 'local', remoteUrl: '', timeoutSec: 900 })
      const [connectionMessage, setConnectionMessage] = useState('')
      const handledJobs = useRef(new Set())

      const [form, setForm] = useState({
        prompt: '',
        negativePrompt: 'lowres, bad anatomy, bad hands, blurry, watermark, text',
        width: 512,
        height: 512,
        steps: 20,
        cfg: 7,
        sampler: 'euler_a',
        scheduler: 'karras',
        seed: '',
        batch: 1,
        initImage: '',
        strength: 0.55,
        hires: false,
        hiresScale: 1.25,
        hiresSteps: 10,
        hiresStrength: 0.45,
        modelId: '',
      })
      const fileRef = useRef(null)
      const storageInputs = useRef({}).current

      const refresh = useCallback(async () => {
        try {
          const next = await api('/api/state')
          setState(next)
          setError('')
          if (!form.modelId) {
            const installed = next.models.filter((m) => m.installed)
            const preferred = installed.find((m) => m.id === next.settings.defaultModelId) || installed[0]
            if (preferred) setForm((prev) => ({ ...prev, modelId: preferred.id }))
          }
          return next
        } catch (err) {
          setError(String(err.message || err))
          return null
        }
      }, [form.modelId])

      useEffect(() => {
        if (!state?.settings) return
        setConnectionForm({ mode: state.settings.mode || 'local', remoteUrl: state.settings.remoteUrl || '', timeoutSec: state.settings.timeoutSec || 900 })
      }, [state?.settings?.mode, state?.settings?.remoteUrl, state?.settings?.timeoutSec])

      const refreshGallery = useCallback(async () => {
        try {
          const data = await api('/api/gallery?limit=48')
          setGallery(data.images || [])
        } catch { /* ignore */ }
      }, [])

      useEffect(() => {
        refresh()
        refreshGallery()
        const timer = setInterval(() => {
          refresh()
          refreshGallery()
        }, 4000)
        return () => clearInterval(timer)
      }, [refresh, refreshGallery])

      // Downloads (model / runtime) run as host jobs; poll them so the panel shows
      // 进行中 / 进度 / 完成 / 失败 instead of silently accepting the click.
      useEffect(() => {
        let alive = true
        const tick = async () => {
          try {
            const data = await api('/api/jobs')
            if (alive) setJobList(data.jobs || [])
          } catch { /* host not ready yet */ }
        }
        tick()
        const timer = setInterval(tick, 1200)
        return () => { alive = false; clearInterval(timer) }
      }, [])

      // A finished install changes what /api/state reports (installed models,
      // active build), so refresh once per finished install job.
      useEffect(() => {
        let shouldRefresh = false
        for (const item of jobList) {
          if (item.state === 'running' || handledJobs.current.has(item.id)) continue
          handledJobs.current.add(item.id)
          if (item.kind === 'model' || item.kind === 'binary') shouldRefresh = true
        }
        if (shouldRefresh) refresh()
      }, [jobList, refresh])

      // Follow the newest generation job while it runs.
      useEffect(() => {
        if (!job?.id) return
        let alive = true
        const tick = async () => {
          try {
            const data = await api('/api/jobs')
            if (!alive) return
            const mine = (data.jobs || []).find((item) => item.id === job.id)
            if (mine) {
              setJob(mine)
              if (mine.state === 'done' || mine.state === 'failed') refreshGallery()
              if (mine.state === 'failed') setError(mine.error || '生成失败')
            }
          } catch { /* ignore */ }
        }
        const timer = setInterval(tick, 900)
        return () => { alive = false; clearInterval(timer) }
      }, [job?.id, refreshGallery])

      const set = (key) => (event) => {
        const raw = event?.target ? event.target.value : event
        const numeric = ['width', 'height', 'steps', 'batch', 'hiresScale', 'hiresSteps', 'seed'].includes(key)
        const floaty = ['cfg', 'strength', 'hiresStrength'].includes(key)
        setForm((prev) => ({
          ...prev,
          [key]: numeric ? (raw === '' ? '' : Number(raw))
            : floaty ? Number(raw)
              : event?.target?.type === 'checkbox' ? event.target.checked : raw,
        }))
      }

      const act = async (label, path, body) => {
        setBusy(label)
        setError('')
        try {
          return await api(path, body)
        } catch (err) {
          setError(String(err.message || err))
          return null
        } finally {
          setBusy('')
        }
      }

      const onPickInit = async (event) => {
        const file = event.target.files?.[0]
        if (!file) return
        const reader = new FileReader()
        reader.onload = () => setForm((prev) => ({ ...prev, initImage: String(reader.result || '') }))
        reader.readAsDataURL(file)
      }

      const onGenerate = async () => {
        if (settings.mode === 'local' && !form.modelId) {
          setError('请先将自备 checkpoint 放入 checkpoints/ 并选择模型')
          return
        }
        setError('')
        const payload = {
          ...form,
          expectedMode: settings.mode,
          expectedUrl: settings.remoteUrl,
          prompt: form.prompt.trim(),
          seed: form.seed === '' ? undefined : Number(form.seed),
          hires: { enabled: form.hires, scale: form.hiresScale, steps: form.hiresSteps, denoisingStrength: form.hiresStrength },
        }
        try {
          const started = await api('/api/generate', payload)
          setJob({ id: started.jobId, state: 'running', percent: 0, message: '' })
        } catch (err) {
          setError(String(err.message || err))
        }
      }

      if (error && !state) {
        return h('div', { className: 'li-root' },
          h('div', { className: 'li-card' },
            h('div', { className: 'li-title' }, '本地生图'),
            h('div', { className: 'li-err' }, error),
            h('div', { className: 'li-sub' }, '插件宿主还没就绪。若刚安装，请重启 DSH 或重新加载页面。')))
      }

      const hardware = state?.hardware
      const server = state?.server
      const settings = state?.settings || {}
      const installed = (state?.models || []).filter((m) => m.installed)
      const buildInstalled = (state?.builds || []).some((b) => b.installed)
      const busyJobs = (state?.builds || []).length ? null : null
      const progressPct = job ? (job.state === 'done' ? 100 : Math.round(job.percent || 0)) : 0

      // Newest job first (the host sorts /api/jobs by startedAt desc).
      const jobFor = (kind, field, value) => (value
        ? jobList.find((item) => item.kind === kind && item[field] === value) || null
        : null)
      const recommendedBuild = hardware?.recommended || ''
      const buildJob = jobFor('binary', 'buildId', recommendedBuild)
      const buildDownloading = buildJob?.state === 'running'

      return h('div', { className: 'li-root' },

        h('div', { className: 'li-card' },
          h('div', { className: 'li-title' }, '连接模式'),
          h('div', { className: 'li-grid' },
            Field({ label: '模式', children: h('select', {
              className: 'li-select', value: connectionForm.mode,
              onChange: (event) => setConnectionForm((old) => ({ ...old, mode: event.target.value })),
            }, h('option', { value: 'local' }, '本机'), h('option', { value: 'remote' }, '远端 sd-server')) }),
            Field({ label: '远端基础地址', children: h('input', {
              className: 'li-input li-mono', type: 'url', placeholder: 'http://<server-host>:12345',
              value: connectionForm.remoteUrl,
              onChange: (event) => setConnectionForm((old) => ({ ...old, remoteUrl: event.target.value })),
            }) }),
            Field({ label: '超时（秒，1–3600）', children: h('input', {
              className: 'li-input li-input-num', type: 'number', min: 1, max: 3600,
              value: connectionForm.timeoutSec,
              onChange: (event) => setConnectionForm((old) => ({ ...old, timeoutSec: Number(event.target.value) })),
            }) })),
          h('div', { className: 'li-row' },
            h('button', { className: 'li-btn', disabled: busy === 'remote-test', onClick: async () => {
              setConnectionMessage('')
              const result = await act('remote-test', '/api/server/test', { ...connectionForm, mode: 'remote' })
              if (result?.ok) setConnectionMessage('连接测试成功（仅验证 /sdapi/v1/options）')
            } }, '测试远端连接'),
            h('button', { className: 'li-btn li-btn-primary', disabled: busy === 'connection-save', onClick: async () => {
              setConnectionMessage('')
              const result = await act('connection-save', '/api/settings', { ...connectionForm, remoteUrl: connectionForm.mode === 'local' ? '' : connectionForm.remoteUrl })
              if (result?.ok) { setConnectionMessage('连接设置已保存'); refresh() }
            } }, '保存连接设置')),
          connectionMessage ? h('div', { className: 'li-sub' }, connectionMessage) : null,
          settings.mode === 'remote' ? h('div', { className: 'li-warn' }, `远端：${settings.remoteUrl}。提示词和输入图会发送到该服务器；不连通时会报错，不会切回本机。远端裸服务仅限可信局域网。`) : null),

        /* ---------------------------------------------------------- 运行环境 */
        settings.mode === 'local' ? h('div', { className: 'li-card' },
          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-title' }, '运行环境',
              server?.state === 'ready' ? Chip({ children: 'sd-server 运行中', tone: 'ok' })
                : server?.state === 'starting' ? Chip({ children: '启动中', tone: 'warn' })
                  : Chip({ children: '未启动' })),
            h('div', { className: 'li-row' },
              h('button', {
                className: 'li-btn',
                disabled: busy === 'stop' || server?.state === 'stopped',
                onClick: async () => { await act('stop', '/api/server/stop', {}); refresh() },
              }, '停止服务'),
              h('button', {
                className: 'li-btn',
                disabled: busy === 'hw',
                onClick: async () => { await act('hw', '/api/hardware/refresh', {}); refresh() },
              }, '重新探测'))),

          hardware
            ? h('div', { className: 'li-sub' },
              `系统 ${hardware.platform}/${hardware.arch} · `,
              (hardware.gpus || []).map((g) => g.name).join(' / ') || '未识别显卡',
              hardware.accel?.vulkan ? ' · Vulkan 可用' : '',
              hardware.recommended ? ` · 推荐构建 ${hardware.recommended}` : '',
              hardware.reason ? ` · ${hardware.reason}` : '')
            : h('div', { className: 'li-sub' }, '正在探测硬件…'),

          h('div', { className: 'li-row' },
            h('span', { className: 'li-sub' }, '运行时构建'),
            h('select', {
              className: 'li-select',
              value: settings.build || '',
              onChange: async (event) => { await act('build', '/api/build/select', { id: event.target.value }); refresh() },
            },
            h('option', { value: '' }, '未选择'),
            ...(state?.builds || []).filter((b) => b.installed).map((b) => h('option', { key: b.id, value: b.id }, `${b.id}（${b.accel}）`))),
            h('button', {
              className: 'li-btn li-btn-primary',
              disabled: buildDownloading || busy === 'build',
              onClick: async () => {
                if (!hardware?.recommended) { setError('还没探测到推荐构建，先点「重新探测」'); return }
                await act('build', '/api/build/install', { id: hardware.recommended })
                refresh()
              },
            }, buildDownloading
              ? `下载中${buildJob?.percent ? ` ${Math.round(buildJob.percent)}%` : '…'}`
              : buildInstalled ? '重新下载推荐构建' : '下载推荐构建')),

          DownloadStatus({ job: buildJob }),

          h('div', { className: 'li-row' },
            Field({ label: '推理后端', children: h('select', {
              className: 'li-select',
              value: settings.backend || '',
              onChange: async (event) => { await act('backend', '/api/settings', { backend: event.target.value }); refresh() },
            },
            h('option', { value: '' }, '自动'),
            h('option', { value: 'Vulkan0' }, 'Vulkan0（核显/独显）'),
            h('option', { value: 'CUDA0' }, 'CUDA0（NVIDIA）'),
            h('option', { value: 'ROCm0' }, 'ROCm0（AMD 独显）'),
            h('option', { value: 'CPU' }, 'CPU')) }),
            Field({ label: '显存上限 GB', children: h('input', {
              className: 'li-input li-input-num',
              type: 'number',
              min: 2,
              max: 48,
              step: 1,
              value: settings.maxVram ?? 6,
              onChange: async (event) => {
                if (event.target.value === '') return
                await act('vram', '/api/settings', { maxVram: Number(event.target.value) })
                refresh()
              },
            }) }),
            Field({ label: 'CPU 线程', children: h('input', {
              className: 'li-input li-input-num',
              type: 'number',
              min: 0,
              max: 64,
              step: 1,
              value: settings.threads ?? 0,
              onChange: async (event) => {
                await act('threads', '/api/settings', { threads: Number(event.target.value || 0) })
                refresh()
              },
            }) }),
            h('button', {
              className: 'li-btn',
              disabled: busy === 'restart',
              onClick: async () => {
                await act('restart', '/api/server/stop', {})
                await act('restart', '/api/server/start', {})
                refresh()
              },
            }, '应用并重启服务')),
          h('div', { className: 'li-sub' },
            '后端与显存上限改动需要重启服务才生效。',
            server?.backend ? ` 当前后端 ${server.backend}` : ''),

          server?.port ? h('div', { className: 'li-sub li-mono' }, `服务端口 127.0.0.1:${server.port}${server.modelName ? ` · 已载入 ${server.modelName}` : ''}`) : null,
          server?.lastError ? h('div', { className: 'li-err' }, server.lastError) : null,
          server?.logs?.length ? h('div', { className: 'li-log' }, server.logs.slice(-6).join('\n')) : null,
          h('div', { className: 'li-sub li-mono' }, `数据目录 ${state?.dataDir || ''}`)) : null,

        /* ------------------------------------------------------------- 存储 */
        h('div', { className: 'li-card' },
          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-title' }, '存储'),
            h('div', { className: 'li-sub' }, '留空用默认位置；改完点保存，已有图片不会搬走')),
          h('div', { className: 'li-grid' },
            Field({ label: '模型目录', children: h('input', {
              className: 'li-input li-mono',
              defaultValue: settings.modelsDir || '',
              placeholder: state?.defaultModelsDir || '',
              ref: (el) => { storageInputs.modelsDir = el },
            }) }),
            Field({ label: '生图保存目录', children: h('input', {
              className: 'li-input li-mono',
              defaultValue: settings.galleryDir || '',
              placeholder: state?.defaultGalleryDir || '',
              ref: (el) => { storageInputs.galleryDir = el },
            }) })),
          h('div', { className: 'li-row' },
            h('button', {
              className: 'li-btn li-btn-primary',
              disabled: busy === 'storage',
              onClick: async () => {
                await act('storage', '/api/settings', {
                  modelsDir: storageInputs.modelsDir?.value ?? '',
                  galleryDir: storageInputs.galleryDir?.value ?? '',
                })
                refresh()
              },
            }, '保存目录设置'),
            h('div', { className: 'li-sub li-mono' },
              `当前 模型 ${state?.modelsDir || ''} · 图片 ${state?.galleryDir || ''}`))),

        /* ------------------------------------------------------------- 模型 */
        settings.mode === 'local' ? h('div', { className: 'li-card' },
          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-title' }, '模型', Chip({ children: `${installed.length}/${(state?.models || []).length}` })),
            h('div', { className: 'li-sub' }, `自备模型放入 ${state?.defaultModelsDir || 'checkpoints/'}；LoRA 放入 loras/。旧 models/ 文件继续识别。`)),
          (state?.models || []).map((model) => h('div', { key: model.id, className: 'li-model' },
              h('div', { style: { flex: '1 1 auto', minWidth: 0 } },
                h('div', null, model.name, ' ', Chip({ children: '已安装', tone: 'ok' })),
                h('div', { className: 'li-sub' }, model.file)),
              h('button', { className: 'li-btn', onClick: async () => { await act('def', '/api/settings', { defaultModelId: model.id }); refresh() } },
                settings.defaultModelId === model.id ? '默认模型' : '设为默认')))) : null,

        /* ------------------------------------------------------------- 生成 */
        h('div', { className: 'li-card' },
          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-title' }, '生成'),
            settings.mode === 'local' ? h('div', { className: 'li-row' },
              h('span', { className: 'li-sub' }, '模型'),
              h('select', {
                className: 'li-select',
                value: form.modelId,
                onChange: set('modelId'),
              },
              ...(installed.length ? installed.map((m) => h('option', { key: m.id, value: m.id }, m.name)) : [h('option', { key: 'none', value: '' }, '无可用模型')]))) : null),

          h('textarea', {
            className: 'li-textarea',
            placeholder: '正向提示词，例如：1girl, silver hair, blue eyes, military uniform, detailed face',
            value: form.prompt,
            onChange: set('prompt'),
          }),
          h('textarea', {
            className: 'li-textarea',
            style: { minHeight: 44 },
            placeholder: '负向提示词',
            value: form.negativePrompt,
            onChange: set('negativePrompt'),
          }),

          h('div', { className: 'li-grid' },
            Field({ label: '宽', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 8, min: 64, max: 1024, value: form.width, onChange: set('width') }) }),
            Field({ label: '高', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 8, min: 64, max: 1024, value: form.height, onChange: set('height') }) }),
            Field({ label: '步数', children: h('input', { className: 'li-input li-input-num', type: 'number', min: 1, max: 80, value: form.steps, onChange: set('steps') }) }),
            Field({ label: 'CFG', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 0.5, min: 1, max: 20, value: form.cfg, onChange: set('cfg') }) }),
            Field({ label: '采样器', children: h('select', { className: 'li-select', value: form.sampler, onChange: set('sampler') }, ...(state?.defaults?.samplers || ['euler_a']).map((s) => h('option', { key: s, value: s }, s))) }),
            Field({ label: '调度器', children: h('select', { className: 'li-select', value: form.scheduler, onChange: set('scheduler') }, ...(state?.defaults?.schedulers || ['karras']).map((s) => h('option', { key: s, value: s }, s))) }),
            Field({ label: '种子（空=随机）', children: h('input', { className: 'li-input li-input-num', value: form.seed, onChange: set('seed') }) }),
            Field({ label: '张数', children: h('input', { className: 'li-input li-input-num', type: 'number', min: 1, max: 8, value: form.batch, onChange: set('batch') }) })),

          h('div', { className: 'li-row' },
            h('button', { className: 'li-btn', onClick: () => fileRef.current?.click() }, form.initImage ? '更换参考图' : '上传参考图（图生图）'),
            h('input', { ref: fileRef, type: 'file', accept: 'image/*', style: { display: 'none' }, onChange: onPickInit }),
            form.initImage ? Chip({ children: '已有参考图', tone: 'ok' }) : null,
            form.initImage
              ? h('button', { className: 'li-btn li-btn-danger', onClick: () => setForm((prev) => ({ ...prev, initImage: '' })) }, '清除')
              : null,
            form.initImage
              ? Field({ label: '重绘幅度', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 0.05, min: 0.05, max: 1, value: form.strength, onChange: set('strength') }) })
              : null),

          h('div', { className: 'li-row' },
            h('label', { className: 'li-row', style: { gap: 6 } },
              h('input', { type: 'checkbox', checked: form.hires, onChange: set('hires') }),
              h('span', null, '高清修复（二次放大）')),
            form.hires
              ? Field({ label: '放大倍数', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 0.25, min: 1.1, max: 4, value: form.hiresScale, onChange: set('hiresScale') }) })
              : null,
            form.hires
              ? Field({ label: '放大步数', children: h('input', { className: 'li-input li-input-num', type: 'number', min: 1, max: 60, value: form.hiresSteps, onChange: set('hiresSteps') }) })
              : null,
            form.hires
              ? Field({ label: '放大重绘', children: h('input', { className: 'li-input li-input-num', type: 'number', step: 0.05, min: 0.05, max: 1, value: form.hiresStrength, onChange: set('hiresStrength') }) })
              : null),

          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-sub' },
              form.hires ? `预计 ${formatSize(form.width * form.hiresScale, form.height * form.hiresScale)}` : `输出 ${formatSize(form.width, form.height)}`,
              ` · ${form.steps} 步`,
              state?.hardware ? ' · 首次生成需加载模型，约 30–60 秒' : ''),
            h('button', {
              className: 'li-btn li-btn-primary',
              disabled: !form.prompt.trim() || !form.modelId || job?.state === 'running',
              onClick: onGenerate,
            }, job?.state === 'running' ? '生成中…' : '生成')),

          job && (job.state === 'running' || job.state === 'done')
            ? h('div', { className: 'li-progress' }, h('i', { style: { width: `${progressPct}%` } }))
            : null,
          job?.message ? h('div', { className: 'li-sub' }, `${job.message || (job.state === 'running' ? '生成中…' : '')}${job.state === 'done' ? ' ✓' : ''}`) : null,
          error ? h('div', { className: 'li-err' }, error) : null),

        /* ------------------------------------------------------------- 画廊 */
        h('div', { className: 'li-card' },
          h('div', { className: 'li-row-between' },
            h('div', { className: 'li-title' }, '最近的生成', Chip({ children: String(gallery.length) })),
            h('button', { className: 'li-btn', onClick: refreshGallery }, '刷新')),
          gallery.length
            ? h('div', { className: 'li-gallery' },
              ...gallery.map((item) => h('div', { key: item.name, className: 'li-thumb', onClick: () => setViewer(item) },
                h('img', { src: absoluteUrl(item.url), alt: item.meta?.prompt || item.name, loading: 'lazy' }),
                h('button', {
                  className: 'li-thumb-del',
                  title: '删除',
                  onClick: async (event) => {
                    event.stopPropagation()
                    await act('del', '/api/gallery/delete', { name: item.name })
                    refreshGallery()
                  },
                }, '×'))))
            : h('div', { className: 'li-sub' }, '还没有图片。生成一张试试。')),

        viewer
          ? h('div', {
            style: {
              position: 'fixed', inset: 0, zIndex: 9999, background: 'rgba(0,0,0,.72)',
              display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 24,
            },
            onClick: () => setViewer(null),
          },
          h('div', {
            style: {
              maxWidth: 900, width: '100%', maxHeight: 'calc(100vh - 48px)', overflowY: 'auto',
              display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10,
            },
            onClick: (event) => event.stopPropagation(),
          },
          h('img', { className: 'li-preview', src: absoluteUrl(viewer.url), alt: viewer.name }),
          h('div', { className: 'li-sub li-mono' },
            `${viewer.meta?.width || ''}×${viewer.meta?.height || ''} · seed ${viewer.meta?.seed ?? '?'} · ${viewer.meta?.sampler || ''} ${viewer.meta?.scheduler || ''} · ${viewer.meta?.steps ?? ''} 步`),
          h('div', { className: 'li-sub' }, viewer.meta?.prompt || ''),
          h('div', { className: 'li-row' },
            h('a', { className: 'li-btn', href: absoluteUrl(viewer.url), download: viewer.name, target: '_blank', rel: 'noreferrer' }, '在新标签打开'),
            h('button', { className: 'li-btn', onClick: () => setViewer(null) }, '关闭'))))
          : null)
    }

    /* ---------------------------------------------------------------- slot */

    return {
      inject: ['slots'],
      apply (ctx) {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: SECTION_ID,
          order: 17,
          label: () => '本地生图',
        }, Panel))
      },
    }
  },
})
