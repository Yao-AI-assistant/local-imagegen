# 本地生图 · Coopanion World

给 [Coopanion](https://github.com/Yao-AI-assistant) 桌宠用的本地出图 World。
后端是 [stable-diffusion.cpp](https://github.com/leejet/stable-diffusion.cpp)(ggml),
不联网、不要 API key,图片和提示词都留在自己机器上。

和仓库里的 [`dsh-plugin/`](../dsh-plugin) 是同一套核心的两个壳:
runtime 安装、模型下载、`sd-server` 监管、生成逻辑一样,这里换成了 Coopanion 的
World 接口和面板。

## 面板

装好后 World 里有四个入口(面板三个、工具两个):

- **出图** — 文生图 / 图生图 / 遮罩重绘三合一。左边写提示词和参数,右边出预览;
  点「开始出图」会自己把 `sd-server` 拉起来,出完的图留在画廊。
- **运行时与模型** — 选运行时构建(Vulkan / CPU / CUDA),挑一张 SD 1.5 底模下载,
  看服务状态;「高级」里有当前端口、显存上限、CPU 线程数。
- **画廊** — 这个 World 生成过的图,点开看大图;每张图旁边一个同名 `.json` 存提示词、
  种子和全部参数。
- **工具** — `local_image_status`(看运行时、模型、服务状态)、
  `local_image_generate`(出图,返回图片附件)。

图也可以由桌宠那边直接要,不用人蹲在面板前点按钮。

## 安装

### 让 AI 帮你装

把下面这段粘给能操作本机文件的 agent:

```
把这个仓库 https://github.com/Yao-AI-assistant/local-imagegen 克隆到本地,
把其中的 coopanion-world 目录复制(或用 junction 链接)到 Coopanion 的
data/extensions/node_modules/cortico-world-local-imagegen,
然后在扩展页启用「本地生图」,告诉我打开 World 面板里的「运行时与模型」。
```

### 手动

1. 把这个目录放进 Coopanion 的 `data/extensions/node_modules/`
   (或者用软链接/junction 指过去,方便改代码后直接生效),目录名要用 `cortico-world-local-imagegen`。
2. 在 Coopanion 的扩展页里启用「本地生图」。
3. 打开 World 面板 →「运行时与模型」,选一个构建装运行时(约 30–90 MB),
   再挑一张底模下载(1.5–2.5 GB)。

权重**不在仓库里**:许可是各个模型自己的,下之前自己看一眼模型页。

## 数据目录

默认是 Coopanion 给这个 World 的数据目录(`data/`),布局和 DSH 版一致:

```
settings.json      端口、显存上限、后端、当前构建、默认模型
bin/<build-id>/    sd-server + DLL
models/            *.safetensors 权重
loras/             LoRA
gallery/           生成的 PNG + JSON
logs/              sd-server 日志
cache/downloads/   断点续传
```

`modelsDir` / `galleryDir` 可以在 World 的配置里指到绝对路径——指到 DSH 那份已经下好的模型库,
就不用再下 2 GB。

## 端口

`sd-server` 默认走 `127.0.0.1:12345`。**DSH 插件默认也是 12345**,两边同时跑会撞。
把这边 `settings.json` 里的 `sdPort` 改成 `12346` 之类的空端口,然后重启 Coopanion。
面板「高级」里那行会显示 settings.json 里写的值;如果当前进程还挂在旧端口上,
它会写成「12346(当前进程还在 12345)」。

## 限制

- 只支持 SD 1.5。
- 核显超过 640×640 容易爆显存,hires 默认 1.25。
- Windows 有完整运行时构建,其它平台的地址还没进目录。
- 面板里切了运行时,重开 Coopanion 又回到 CPU:Coopanion 主配置里的
  `worlds.local-imagegen.build` 会盖掉 World 自己的 `settings.json`,以主配置为准。

## 许可

代码 MIT,见 [LICENSE](LICENSE)。运行时和模型权重是第三方,各有各的条款。
