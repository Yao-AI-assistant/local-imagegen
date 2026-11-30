// Best-effort hardware probe used only to pre-select a runtime build.
// It never fails hard: an unknown machine simply gets the CPU build suggested.

import fsp from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec = promisify(execFile)

async function run (cmd, args, timeout = 8000) {
  try {
    const { stdout } = await exec(cmd, args, { timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024 })
    return stdout
  } catch {
    return ''
  }
}

async function windowsGpus () {
  const out = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
    'Get-CimInstance Win32_VideoController | Select-Object -ExpandProperty Name'])
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}

async function linuxGpus () {
  const out = await run('sh', ['-c', 'lspci 2>/dev/null | grep -Ei "vga|3d|display" || true'])
  return out.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)
}

export async function probeHardware () {
  const gpus = process.platform === 'win32'
    ? await windowsGpus()
    : (process.platform === 'linux' ? await linuxGpus() : [])
  const joined = gpus.join(' | ').toLowerCase()
  const hasNvidia = /nvidia|geforce|quadro|rtx|gtx/.test(joined) || Boolean(await run('nvidia-smi', ['-L']))
  const hasAmd = /amd|radeon/.test(joined)
  const hasIntel = /intel|arc|iris/.test(joined)

  let vulkan = false
  if (process.platform === 'win32') {
    const dll = path.join(process.env.SystemRoot || 'C:/Windows', 'System32', 'vulkan-1.dll')
    try {
      await fsp.access(dll)
      vulkan = true
    } catch {
      vulkan = false
    }
  } else {
    vulkan = Boolean(await run('sh', ['-c', 'command -v vulkaninfo || ls /usr/lib/x86_64-linux-gnu/libvulkan.so* 2>/dev/null | head -1']))
  }

  let recommended = 'win-cpu-x64'
  let reason = '未检测到可用的 GPU 加速路径，先给 CPU 构建'
  if (process.platform !== 'win32') {
    recommended = ''
    reason = '本插件目前只准备了 Windows 构建；当前系统的构建需要在发行包列表里自行确认'
  } else if (hasNvidia) {
    recommended = 'win-cuda12-x64'
    reason = '检测到 NVIDIA 显卡，CUDA 12 构建吞吐最高'
  } else if (vulkan) {
    recommended = 'win-vulkan-x64'
    reason = `Vulkan 运行时可加载${hasAmd ? '，检测到 AMD 显卡' : hasIntel ? '，检测到 Intel 显卡' : ''}`
  }

  return {
    platform: process.platform,
    arch: process.arch,
    gpus,
    accel: { nvidia: hasNvidia, amd: hasAmd, intel: hasIntel, vulkan },
    recommended,
    reason,
  }
}
