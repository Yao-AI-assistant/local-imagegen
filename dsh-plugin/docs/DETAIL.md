# local-imagegen

在本机跑 Stable Diffusion 1.5，不联网、不需要 API key、不按张计费。

## 它做什么

- **运行环境**：按你的显卡自动挑 stable-diffusion.cpp 构建（NVIDIA→CUDA 12，有 Vulkan→Vulkan，都没有→纯 CPU），首次运行自动下载解压到数据目录。
- **模型**：SD1.5 单文件 `.safetensors`，内置 Anything V5 / ChilloutMix / AbsoluteReality / QteaMix / CuteYukiMix / SD1.5 官方六个入口，一个按钮下载，下载后可完全离线。也可以把自己的 `.safetensors` 直接丢进 `models/`。
- **生成**：文生图、图生图（上传参考图 + 重绘幅度）、高清修复（生成后二次 img2img 放大）、提示词 / 负向提示词 / 尺寸 / 步数 / CFG / 采样器 / 调度器 / 种子 / 批量。
- **画廊**：最近 48 张，点开看参数，可单张删除；每张图旁边有同名 `.json` 记录完整参数。

## 数据在哪

一个目录装下全部内容，拷走即可迁移：

```
<插件目录>/data/            ← 默认（目录可写时）
~/.dsh/local-imagegen/      ← 插件装在只读位置时回退
  bin/<build-id>/           sd-server.exe 等二进制
  models/                   *.safetensors
  loras/                    LoRA（自动作为 --lora-model-dir 传入）
  gallery/                  生成结果 + .json 参数
  logs/  cache/downloads/   日志与下载中间文件
```

在 `data/settings.json` 里写 `{"dataDir": "D:/ai/local-imagegen"}` 可以改到任意位置。

## 给 Agent 用的工具

| 工具 | 用途 |
| --- | --- |
| `local_imagegen_status` | 硬件、后端、已装构建、已装模型、服务状态 |
| `local_imagegen_models` | `list` / `download` / `delete` / `install-build` |
| `local_imagegen_generate` | 文生图 / 图生图 / 高清修复，返回 PNG 绝对路径 |

## 端口

面板与宿主之间是一条只监听 `127.0.0.1` 的 HTTP 控制接口，端口从 `31234` 起自动找一个空的（面板会自行探测）。sd-server 自己的端口默认 `12345`。

## 已知边界

- 只为能跑 512×512–768×768 的 SD1.5 系模型设计；SDXL 在 12GB 共享内存的核显上不现实。
- AMD 的 XDNA NPU 目前没有任何本地推理后端支持，所以本插件只用 CPU / Vulkan / CUDA。
- 高清修复是我们自己做的第二遍 img2img，不用 sd.cpp 内置的 `hires` 块——后者在 512→1024 上实测十分钟不收敛。
