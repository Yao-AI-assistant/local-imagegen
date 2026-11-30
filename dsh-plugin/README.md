# local-imagegen

Local Stable Diffusion image generation as a DSH plugin. No cloud API, no API key, no cost per image.

The plugin ships a small control panel under **Settings → 本地生图** and three agent tools. Everything runs on your own machine through [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) (ggml), so a plain CPU works, and a Vulkan / CUDA / ROCm GPU makes it fast.

Measured on a Ryzen 7 6800U + Radeon 680M (Vulkan, SD 1.5, 512×512): **20 steps ≈ 50 s**, 10 steps ≈ 28 s, img2img 8 steps ≈ 25 s. A discrete NVIDIA card is roughly an order of magnitude faster.

## What it does

- **Models** – download SD 1.5 single-file checkpoints (`anything-v5`, `chilloutmix`, `absolute-reality`, `qteamix`, `cuteyukimix`, `sd15-base`) from a Hugging Face mirror, or drop your own `.safetensors` into the model folder. Only one model lives in memory at a time; switching restarts the local server.
- **Runtime** – the matching `sd.cpp` build is downloaded automatically on first use (Vulkan / CUDA 12 / CPU / ROCm 10.1 on Windows), or chosen by hand in the panel.
- **Generation** – text-to-image, image-to-image with a reference picture and denoising strength, and hires fix (a second img2img pass at 1.1–4×).
- **LoRA** – put `*.safetensors` files in `data/loras`; the folder is passed to the runtime with `--lora-model-dir`.
- **Gallery** – every image is written to `data/gallery` with a sidecar `.json` holding the prompt, seed and full parameter set, so anything can be reproduced.

## Install

Inside DSH, ask the agent to install the bundle from this directory, or:

```
plugin_manager { action: "install_bundle", target: "<absolute path to this folder>" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
```

Then reload the web page and open **Settings → 本地生图**.

### Let an agent do it

Paste this into the DSH agent and it clones and installs the plugin by itself:

```
把这个仓库 https://github.com/Yao-AI-assistant/local-imagegen 克隆到你自己的目录,
然后用 plugin_manager 安装其中的 dsh-plugin 子目录并启用:
plugin_manager { action: "install_bundle", target: "<克隆路径>/dsh-plugin" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
装完告诉我刷新页面、打开「设置 → 本地生图」。
```

First run creates `data/` next to this package and downloads a runtime build (~30–90 MB). Model files are **not** bundled; pick one in the panel and press download (1.5–2.5 GB each).

## Data layout

```
data/
  settings.json      chosen build, port, maxVram, backend, default model
  bin/<build-id>/    sd-server.exe + DLLs
  models/            *.safetensors checkpoints
  loras/             LoRA files
  gallery/           generated PNG + JSON sidecars
  logs/              sd-server stdout/stderr
  cache/downloads/   resumable *.part files
```

`data/` is writable-next-to-the-package when the package lives somewhere writable (that is what makes the folder portable). Installed from a read-only location, the plugin falls back to `~/.dsh/local-imagegen`. Set `dataDir` in `settings.json` to pin it anywhere.

## Agent tools

| Tool | Purpose |
| --- | --- |
| `local_imagegen_status` | GPU/CPU detection, chosen backend, installed models, server state, data directory |
| `local_imagegen_models` | `list` / `download` / `delete` a model, `install-build` a runtime |
| `local_imagegen_generate` | prompt, negative prompt, size, steps, cfg, sampler, scheduler, seed, batch, `initImage` + `strength`, `hires` + `hiresScale` / `hiresSteps` / `hiresStrength` |

`local_imagegen_generate` returns absolute PNG paths and the seeds used.

## Requirements and limits

- **SD 1.5 only.** SDXL needs far more VRAM than an iGPU has; the catalog is deliberately SD 1.5.
- **Integrated GPUs run out of memory above ~640×640.** Hires scale defaults to 1.25 for that reason. Raise `maxVram` in the panel if you have a discrete card; lower it if allocation fails.
- Windows is fully supported. macOS/Linux builds of `sd.cpp` are published too, but only the Windows asset URLs are in the catalog today.
- The panel talks to a `127.0.0.1` control API on ports 31234–31253, so it works in any browser on the same machine. Nothing is exposed to the network.

## License

Plugin code: MIT. Model weights keep their own licenses — check each model page before redistributing anything you generate or download.
