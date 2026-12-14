# local-imagegen

通过 stable-diffusion.cpp 生成图片，支持本机运行和显式配置的远端 sd-server。远端提示词、参数和输入图片会发送到所填地址；无鉴权的远端服务只限可信局域网。

## 功能

- 本机运行时安装与管理；默认监听 `127.0.0.1:12345`。
- 文生图、图生图、遮罩重绘、高清修复和画廊。
- 自备 checkpoint 放入 `data/checkpoints/`，LoRA 放入 `data/loras/`。兼容已有 `data/models/` 文件和旧模型 ID；不会移动或删除权重。
- 远端模式测试 `GET /sdapi/v1/options`，文生图使用 `/sdcpp/v1/img_gen` 与 `/sdcpp/v1/jobs/{id}`，图生图和遮罩重绘使用 `/sdapi/v1/img2img`。连接错误、HTTP 错误和超时会显示，不会回退到本机。

## 数据目录

```text
<插件目录>/data/            默认（可写时）
~/.dsh/local-imagegen/      插件目录只读时回退
  bin/<build-id>/           本机 sd-server 与运行库
  checkpoints/              自备底模
  models/                   旧目录兼容
  loras/                    自备 LoRA
  gallery/                  图片与 JSON 参数
  logs/ cache/downloads/    本机服务日志与运行时下载临时文件
```

可在 `data/settings.json` 配置 `dataDir`、绝对路径 `modelsDir`、`mode`、`remoteUrl` 和 `timeoutSec`。默认 `mode` 为 `local`，超时默认 900 秒，范围 1–3600 秒。

## Agent 工具

| 工具 | 用途 |
|---|---|
| `local_imagegen_status` | 硬件、运行时、模型及连接状态；远端可用 `test=true` 测试 |
| `local_imagegen_models` | `list` / `install-build`；checkpoint 下载和删除入口已关闭 |
| `local_imagegen_generate` | 文生图、图生图和高清修复 |

## 获取模型

本插件不下载或分发权重。自行从模型作者获取，放到 `checkpoints/` 与 `loras/`，并确认相应许可。SD 1.5、SDXL、Illustrious XL 的来源参考与 8 GB 显存起步参数见[仓库总说明](../../README.md#模型与链接)。

## 许可

插件代码采用 MIT。运行时和模型权重各自遵循其许可条款。
