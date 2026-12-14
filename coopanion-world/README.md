# 本地生图 · Coopanion World

通过 [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp) 在本机或指定的远端 `sd-server` 生成图片。面板支持文生图、图生图、遮罩重绘和画廊。工具 `local_image_status` 查看状态，`local_image_generate` 返回单张图片附件（上限 5 MiB）。

## 启用

将本目录复制或链接到 Coopanion 的 `data/extensions/node_modules/cortico-world-local-imagegen`，在扩展页启用「本地生图」。打开「运行时与模型」，选择出图位置。需要 Node.js 22 或更新版本。

## 本机（默认）

1. 按设备安装 Windows x64 运行时。此操作会访问 GitHub 下载官方构建。
2. 将自备底模放入 `checkpoints/`，LoRA 放入 `loras/`。请使用可信、有权使用的权重。World 不提供模型下载。
3. 点「重新扫描」并设定默认底模，然后在「出图」面板生成。World 会按需启动本机 `sd-server` 并传入 LoRA 目录。目录仅扫描顶层普通文件，识别 `.safetensors`、`.ckpt` 和 `.gguf`，实际兼容性取决于运行时和模型架构。

旧 `models/` 中的底模及原有六个模型 ID 仍可用。同名时优先使用 `checkpoints/`，不会搬移或删除文件。设置 `modelsDir` 绝对路径后只扫描指定目录。工具可通过 `modelId` 指定扫描到的文件名（含扩展名）。

本机默认监听 `127.0.0.1:12345`。同时运行多个实例时，给各实例分配不同的 `sdPort`，保存后重启。修改本机运行时或设备后，先停止本机服务，再重新出图。

## 远端

1. 若本 World 的本机服务正在运行，先在「出图」中停止它。准备好已加载模型的远端 `sd-server`。
2. 选择「远端 sd-server」，填写 HTTP(S) 基础地址，例如 `http://<server-host>:12345`。不支持 URL 账号密码、查询参数、片段或重定向。
3. 设定超时，点「测试连接」再点「保存连接」。测试只读 `GET /sdapi/v1/options`，不会出图或自动切换。文生图使用 `POST /sdcpp/v1/img_gen` 和 `/sdcpp/v1/jobs/{id}`，图生图与遮罩使用 `POST /sdapi/v1/img2img`。仅能通过连接测试的服务未必支持全部接口。

远端模式使用服务端当前模型，无需安装本机运行时或底模。提示词、参数、所选参考图和遮罩会发给该地址。只连接可信服务，跨网络请使用 HTTPS。World 不管理远端进程，断连或超时会报错，不会自动改用本机。超时只结束本次等待，远端任务可能仍在运行。

## 设置与存储

默认根目录为 `<World 数据目录>/local-imagegen/`。可在 World 配置中以绝对路径覆盖 `dataDir`、`modelsDir`、`galleryDir`，重启生效。面板保存的连接设置位于根目录的 `settings.json`，示例如下。

```json
{
  "mode": "remote",
  "remoteUrl": "http://<server-host>:12345",
  "timeoutSec": 900
}
```

`mode` 默认为 `local`，`remoteUrl` 默认为空，`timeoutSec` 默认 900 秒，可填 1–3600 的整数。若宿主在 `worlds.local-imagegen` 中显式传入同名配置，重启后以宿主配置为准。

`gallery/` 保存生成的 PNG 和含提示词、种子等参数的同名 JSON，两种模式都在本机保存。`bin/` 存放运行时，`cache/downloads/` 用于运行时下载。

代码采用 [MIT 许可](LICENSE)。运行时和权重各自遵循其许可条款。
