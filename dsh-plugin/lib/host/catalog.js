// Runtime builds are official GitHub release assets (leejet/stable-diffusion.cpp).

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

export function buildById (id) {
  return BUILDS.find((b) => b.id === id) || null
}

export function buildUrl (asset) {
  return `${SDCPP_RELEASE.base}/${asset}`
}
