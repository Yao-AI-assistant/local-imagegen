# local-imagegen

Stable Diffusion 本机生图插件，提供 DeepSeek Harness（DSH）和 Coopanion World 两个版本。两端都支持本机 `sd-server` 和用户指定的远端 `sd-server`；远端地址必须显式配置，不可用时会报告连接或超时错误，不会回退到本机。

| 目录 | 宿主 | 安装入口 |
|---|---|---|
| [dsh-plugin/](dsh-plugin/README.md) | DSH | 插件 bundle |
| [coopanion-world/](coopanion-world/README.md) | Coopanion | World 扩展 |

两个外壳分别维护同一套 `stable-diffusion.cpp` 相关能力；修改时需检查两端。两端生成的图和元数据保存在本机 gallery。远端模式会向远端发送提示词、参数和图生图/遮罩输入图。

## 安装

### DSH

在 DSH Agent 中，从此目录安装并启用 bundle：

```text
plugin_manager { action: "install_bundle", target: "<本仓库绝对路径>/dsh-plugin" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
```

刷新 DSH 页面，打开「设置 → 本地生图」。也可在 Agent 中让其克隆本仓库，并按上面命令安装。使用说明见 [DSH README](dsh-plugin/README.md)。

### Coopanion World

将 `coopanion-world/` 复制或链接到 Coopanion 的 `data/extensions/node_modules/cortico-world-local-imagegen`，在扩展页启用「本地生图」，再打开 World 面板「运行时与模型」。需要 Node.js 22 或更新版本。详细配置见 [World README](coopanion-world/README.md)。

## 模型与链接

本插件不提供模型下载入口，也不随仓库分发权重。用户需自行取得并确认授权，将底模放入 `checkpoints/`、LoRA 放入 `loras/`。旧 `models/`、既有模型文件和旧模型 ID 继续兼容；升级不移动、不删除权重。远端模式使用远端服务已加载的模型，不需要在客户端安装运行时或模型。

| 系列 | 模型获取参考 | 备注 |
|---|---|---|
| SD 1.5 | [Stable Diffusion v1.5（官方模型卡）](https://huggingface.co/stable-diffusion-v1-5/stable-diffusion-v1-5) | 单文件 checkpoint 兼容性取决于 `sd-server` 构建及模型格式 |
| SDXL 1.0 | [SDXL Base 1.0（官方模型卡）](https://huggingface.co/stabilityai/stable-diffusion-xl-base-1.0) | 对显存/内存需求更高 |
| Illustrious XL | [Illustrious XL（模型作者页面）](https://huggingface.co/OnomaAIResearch/Illustrious-xl-early-release-v0) | 第三方权重；逐项阅读作者许可 |
| LoRA | [Hugging Face 模型搜索](https://huggingface.co/models?pipeline_tag=text-to-image&search=LoRA) | 需与底模系列匹配；逐项确认许可 |
| 运行时 | [stable-diffusion.cpp Releases](https://github.com/leejet/stable-diffusion.cpp/releases) | 使用 `sd-server`，不是 `sd-cli` |

以上链接用于查找来源，不代表插件可验证权重质量、许可或每个格式都能被所选构建读取。

## 远端服务

两端都在面板中选择「远端 sd-server」，输入完整 HTTP(S) 基础地址并设置超时，先测通再保存。默认超时 900 秒，允许 1–3600 秒。测试会读取 `/sdapi/v1/options`；单次测试成功只证明该路由可达，文生图、图生图和遮罩还取决于服务器对应 API 是否兼容。远端连接断开或 API 返回错误时会显示错误，不会在本机启动服务或静默回退。

示例（Docker Hub/GHCR 官方项目镜像；按所用镜像版本、GPU runtime 和模型文件路径调整）：

```sh
docker run --rm --init \
  -v "$PWD/models:/models:ro" \
  -p 12345:1234 \
  --entrypoint /sd-server \
  ghcr.io/leejet/stable-diffusion.cpp:master-cuda \
  -m /models/sd15.safetensors --listen-ip 0.0.0.0 --listen-port 1234
```

`--listen-ip 0.0.0.0` 会让容器端口对宿主网络可达。设置宿主机防火墙仅允许可信局域网来源；DSH/Coopanion 连接时填宿主可达地址，例如 `http://<server-host>:12345`。若需在公网或跨不可信网络访问，请在可信网络边界前配置认证与 HTTPS 反向代理。`sd-server` 自身不提供鉴权，裸服务仅限可信局域网，不要直接暴露公网。官方容器用法参见 [stable-diffusion.cpp Docker 文档](https://github.com/leejet/stable-diffusion.cpp/blob/master/docs/docker.md)。

## 8 GB 显存起步参数

以下是降低显存压力的起点，不保证所有 GPU、驱动、采样器和权重组合都能运行；出现 OOM 时先减少尺寸/批次或改用更低精度量化权重。插件提供尺寸、步数、批次等生图参数，服务启动的高级额外参数须与实际 `sd-server --help` 一致。

| 系列 | 起步建议 | 备注 |
|---|---|---|
| SD 1.5 | 512×512、batch 1、20–28 steps；显存允许再升到 640–768 方图 | 可先用 FP16 checkpoint；尽量不启用 hires |
| SDXL / Illustrious | 先试 768×768、batch 1、20–30 steps；显存不足降到 640×640 或采用更低精度量化权重 | 8 GB 处于紧张区间，受权重格式、VAE、后端影响明显；1024 方图未必可运行 |

`--diffusion-fa` 在上游文档和讨论中有记录，部分版本把它作为旧式别名；使用固定构建前仍应查该构建的 `sd-server --help`。`--clip-on-cpu` 未能从当前仓库锁定的运行时源码/二进制现场核实，因此这里不把它作为可用参数，也不将其写进示例。上游参数会随版本调整，见 [上游项目](https://github.com/leejet/stable-diffusion.cpp) 和 [flash attention 讨论](https://github.com/leejet/stable-diffusion.cpp/discussions/2281)。

## 安全与数据

远端连接没有内置鉴权；只连接可信 LAN 服务。检查模型许可后再使用或分发。运行时、模型权重、生成图片和日志均不属于源码发布内容；不要将这些产物提交到仓库。

## 验证与发布

在仓库根目录执行双端静态检查、端到端模拟回归和 npm pack 清单审查。真实模型推理需用户自己的运行时、权重和硬件；模拟结果不能视作真实生图验证。仓库不自动安装、启用宿主插件，不操作远端主机，也不推送提交。

## 许可

仓库代码采用 MIT 许可，见 [LICENSE](LICENSE)。运行时、模型权重和第三方依赖按各自条款使用。
