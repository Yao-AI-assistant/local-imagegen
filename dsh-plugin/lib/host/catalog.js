// What can be installed: stable-diffusion.cpp runtime builds and SD1.5 checkpoints.
//
// Runtime builds are official GitHub release assets (leejet/stable-diffusion.cpp).
// Checkpoints are the original-licence safetensors behind the six models the
// Local Dream APK shipped, fetched through a mirror because huggingface.co
// itself is not reachable from this machine.

export const SDCPP_RELEASE = {
  tag: 'master-1154-3d0df00',
  api: 'https://api.github.com/repos/leejet/stable-diffusion.cpp/releases/latest',
  base: 'https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1154-3d0df00',
}

// accel decides which hardware a build targets; the panel shows all of them so
// a machine without CUDA still has the entry visible (and usable later).
export const BUILDS = [
  {
    id: 'win-vulkan-x64',
    label: 'Windows x64 · Vulkan',
    accel: 'vulkan',
    asset: 'sd-master-3d0df00-bin-win-vulkan-x64.zip',
    sizeHint: 32700000,
    note: 'AMD / Intel / NVIDIA 均可走 Vulkan；本机 Radeon 680M 实测可用',
  },
  {
    id: 'win-cuda12-x64',
    label: 'Windows x64 · CUDA 12',
    accel: 'cuda',
    asset: 'sd-master-3d0df00-bin-win-cuda12-x64.zip',
    sizeHint: 449000000,
    runtime: 'cudart-sd-bin-win-cu12-x64.zip',
    runtimeSizeHint: 590900000,
    note: 'NVIDIA 独显；需要 CUDA 运行时（会自动补下 cudart 包）',
  },
  {
    id: 'win-cpu-x64',
    label: 'Windows x64 · CPU',
    accel: 'cpu',
    asset: 'sd-master-3d0df00-bin-win-cpu-x64.zip',
    sizeHint: 20000000,
    note: '兜底：无 Vulkan 驱动、无独显时用',
  },
  {
    id: 'win-rocm-x64',
    label: 'Windows x64 · ROCm 10.1',
    accel: 'rocm',
    asset: 'sd-master-3d0df00-bin-win-rocm-10.1.0-x64.zip',
    sizeHint: 306000000,
    note: 'AMD 独显（gfx 架构）；核显不在 ROCm 支持列表内',
  },
]

export const MIRRORS = ['https://hf-mirror.com', 'https://huggingface.co']

// sizeHint is a sanity hint; the downloader prefers the size the server reports
// and always records the final byte count on disk.
export const MODELS = [
  {
    id: 'anything-v5',
    name: 'Anything V5.0 (PRT)',
    repo: 'swl-models/Anything-v5.0-PRT',
    file: 'Anything-v5.0-PRT.safetensors',
    sizeHint: 2132625616,
    family: 'sd1',
    note: '二次元通用',
  },
  {
    id: 'chilloutmix',
    name: 'ChilloutMix (non-EMA fp16)',
    repo: 'swl-models/chilloutmix',
    file: 'Chilloutmix-non-ema-fp16.safetensors',
    sizeHint: 2546000000,
    family: 'sd1',
    note: '写实人像',
  },
  {
    id: 'absolute-reality',
    name: 'AbsoluteReality 1.8.1',
    repo: 'Lykon/AbsoluteReality',
    file: 'AbsoluteReality_1.8.1_pruned.safetensors',
    sizeHint: 2132625616,
    family: 'sd1',
    note: '写实风格',
  },
  {
    id: 'qteamix',
    name: 'QteaMix (fp16)',
    repo: 'chenxluo/QteaMix',
    file: 'QteaMix-fp16.safetensors',
    sizeHint: 2546000000,
    family: 'sd1',
    note: '二次元 / 半写实混合',
  },
  {
    id: 'cuteyukimix',
    name: 'CuteYukiMix v4.0',
    repo: 'swl-models/CuteYukiMix-v4.0',
    file: 'CuteYukiMix-v4.0.safetensors',
    sizeHint: 2132625616,
    family: 'sd1',
    note: '萌系二次元',
  },
  {
    id: 'sd15-base',
    name: 'SD 1.5 base (ema only)',
    repo: 'stable-diffusion-v1-5/stable-diffusion-v1-5',
    file: 'v1-5-pruned-emaonly.safetensors',
    sizeHint: 4265000000,
    family: 'sd1',
    note: '官方底模，LoRA 兼容性最好',
  },
]

export function buildById (id) {
  return BUILDS.find((b) => b.id === id) || null
}

export function modelById (id) {
  return MODELS.find((m) => m.id === id) || null
}

export function modelUrl (model, mirror = MIRRORS[0]) {
  return `${mirror}/${model.repo}/resolve/main/${encodeURIComponent(model.file)}`
}

export function buildUrl (asset) {
  return `${SDCPP_RELEASE.base}/${asset}`
}
