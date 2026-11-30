# local-imagegen

本地版 Stable Diffusion 出图,给两个宿主用:一个 **DSH 插件**、一个 **Coopanion World**。
不调云端 API,不要 API key,每张图不花钱——全部跑在自己的机器上,后端是
[stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)(ggml)。
纯 CPU 能跑,有 Vulkan / CUDA / ROCm 的显卡会快很多。

> Local Stable Diffusion image generation for two hosts: a **DSH plugin** and a
> **Coopanion World**. No cloud API, no key, no per-image cost. Everything runs locally
> through [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp).

## 两个版本

| 目录 | 宿主 | 装在哪 | 用法 |
| --- | --- | --- | --- |
| [`dsh-plugin/`](dsh-plugin) | DeepSeek Harness(DSH) | DSH 的插件目录 | 设置 → 本地生图 面板 + 三个 agent 工具 |
| [`coopanion-world/`](coopanion-world) | Coopanion(桌宠) | Coopanion 的 extensions 目录 | World 面板「运行时与模型 / 画廊」+ 两个工具 |

两边共用同一套核心(runtime 安装、模型下载、`sd-server` 监管、生成),
差别只在外壳;`dsh-plugin/lib/host/` 和 `coopanion-world/src/core/` 是同一份代码的两处副本,
改一边记得同步另一边。

## 它能做什么

- **模型**:从 Hugging Face 镜像下 SD 1.5 单文件权重(`anything-v5`、`chilloutmix`、
  `absolute-reality`、`qteamix`、`cuteyukimix`、`sd15-base`),或者自己把 `.safetensors`
  丢进模型目录。同一时间只加载一个模型,换模型会重启本地服务。
- **运行时**:第一次用的时候按显卡自动下对应的 `sd.cpp` 构建(Win 上 Vulkan / CUDA 12 / CPU / ROCm),
  也可以手动在面板里选。
- **出图**:文生图;图生图(带参考图和去噪强度);hires fix(第二轮 img2img,1.1–4×)。
- **LoRA**:`data/loras` 里的 `*.safetensors` 会通过 `--lora-model-dir` 交给运行时。
- **画廊**:每张图都写进 `data/gallery`,旁边一个同名 `.json` 存提示词、种子和全部参数,随时能复现。

## 安装

### 让 AI 帮你装

把下面对应的那一段整段粘给你的 agent——DSH 里那个,或者能开 shell 的桌宠——
它会自己去 clone、放位置、启用。装完你再刷新页面/重载就行。

**DSH**(粘给 DSH 里的 agent):

```
把这个仓库 https://github.com/Yao-AI-assistant/local-imagegen 克隆到你自己的目录,
然后用 plugin_manager 安装其中的 dsh-plugin 子目录并启用:
plugin_manager { action: "install_bundle", target: "<克隆路径>/dsh-plugin" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
装完告诉我刷新页面、打开「设置 → 本地生图」。
```

**Coopanion**(粘给桌宠或任意能操作文件的 agent):

```
把这个仓库 https://github.com/Yao-AI-assistant/local-imagegen 克隆到本地,
把其中的 coopanion-world 目录复制(或用 junction 链接)到 Coopanion 的
data/extensions/node_modules/cortico-world-local-imagegen,
然后在扩展页启用「本地生图」,告诉我打开 World 面板里的「运行时与模型」。
```

### 手动装

**DSH**:

```
plugin_manager { action: "install_bundle", target: "<dsh-plugin 的绝对路径>" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
```

刷新页面,打开 **设置 → 本地生图**。

**Coopanion**:把 `coopanion-world/` 放进 Coopanion 的 `data/extensions/node_modules/`
（或者软链接过去,目录名用 `cortico-world-local-imagegen`),在扩展页启用,
World 里就会出现「运行时与模型」「画廊」两个面板。
细节见 [`coopanion-world/README.md`](coopanion-world/README.md)。

第一次运行会在包旁边建一个 `data/` 目录并下运行时构建(约 30–90 MB)。
权重**不带在仓库里**,在面板里挑一个点下载(每个 1.5–2.5 GB)。

## 数据目录

```
data/
  settings.json      用的构建、端口、显存上限、后端、默认模型
  bin/<build-id>/    sd-server.exe + DLL
  models/            *.safetensors 权重
  loras/             LoRA
  gallery/           生成的 PNG + 同名 JSON
  logs/              sd-server 的 stdout / stderr
  cache/downloads/   断点续传用的 *.part
```

包放在可写的位置时 `data/` 就在包旁边;装在只读位置时退到用户目录。
`settings.json` 里的 `dataDir` 可以把它钉在任意绝对路径——两份可以共用一个模型库,
省一次 2 GB 的下载。

## 端口

`sd-server` 默认监听 `127.0.0.1:12345`(稳定扩散那边的惯例端口)。
**两个宿主同时开时会把端口撞掉**:把其中一边 `settings.json` 里的 `sdPort` 改成别的
(比如 Coopanion 那份用 `12346`),改完重启宿主。Coopanion 面板的「高级」里能看到当前用的端口。

## 要求与限制

- **只支持 SD 1.5。** SDXL 对显存的要求远超核显,这个是刻意的。
- **核显超过 640×640 容易爆显存。** 所以 hires 默认 1.25;有独显可以把面板里的显存上限调高,
  分配失败就调低。
- Windows 有完整的运行时构建;macOS / Linux 的 `sd.cpp` 也有官方构建,但目录里现在只有 Windows 的地址。
- 权重有自己的许可,和这个仓库的 MIT 不是一回事——商用或再分发之前自己逐个看清楚。

## 许可

插件代码 MIT,见 [LICENSE](LICENSE)。第三方运行时和模型权重各有各的条款。
