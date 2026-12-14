# local-imagegen for DSH

A DSH plugin for image generation with stable-diffusion.cpp. Use a local `sd-server` or explicitly configure a remote server. Remote mode reports connection, HTTP and timeout failures and never starts a local server or silently falls back. The settings panel lives under **Settings → 本地生图**.

## Install

From the DSH agent, install the bundle from this directory and enable it:

```text
plugin_manager { action: "install_bundle", target: "<absolute path>/dsh-plugin" }
plugin_manager { action: "set_bundle", target: "@local/local-imagegen", enabled: true }
```

Refresh the DSH page and open **Settings → 本地生图**. The bundle requires a DSH version that supports this package manifest and its declared dependencies.

## Local mode

Local mode is the default. Install a runtime build from the panel, place your own checkpoint files in `data/checkpoints/` and LoRAs in `data/loras/`, select a model and start the server. Recognized checkpoint extensions are `.safetensors`, `.ckpt`, and `.gguf`; actual support depends on the selected stable-diffusion.cpp build and model architecture. Existing `data/models/` files and known model IDs remain recognized. Existing files are not moved or deleted. An absolute `modelsDir` setting may point to an existing model directory.

The local server binds to `127.0.0.1` by default. Runtime installs and model weights are separate: this plugin no longer offers bundled checkpoint downloads. Get weights from their authors and verify their licenses. See the [project model table](../README.md#模型与链接).

## Remote mode

In the panel choose **Remote sd-server**, enter its base URL, set the timeout, test the connection and save. Timeout defaults to 900 seconds and accepts 1–3600 seconds. The test requests `GET /sdapi/v1/options`; test success confirms only that route responds. Text generation uses the stable-diffusion.cpp async API (`/sdcpp/v1/img_gen`, `/sdcpp/v1/jobs/{id}`); image-to-image and mask inpainting use `/sdapi/v1/img2img`. The remote service must support the routes used by your operation.

Remote mode uses the model already loaded on the server. Prompts, generation parameters, and any input/mask image are sent to the configured endpoint. Runtime install and local start/stop actions are unavailable in remote mode. HTTP errors, disconnects and timeouts are reported; the plugin does not switch to local generation. A timeout stops waiting locally, but the server may still finish the request.

`sd-server` has no built-in authentication. Use only a trusted LAN, or put an authenticated HTTPS proxy at the network boundary; never expose the bare service to the public internet. A Docker launch example and the 8 GB SD 1.5 / SDXL / Illustrious starting settings are in the [project README](../README.md#远端服务).

## Data layout

```text
data/
  settings.json      mode, remoteUrl, timeoutSec, local runtime settings
  bin/<build-id>/    local sd-server binary and libraries
  checkpoints/       user-supplied base checkpoints
  models/            legacy checkpoint directory (kept for compatibility)
  loras/             user-supplied LoRA files
  gallery/           generated PNG and JSON metadata
  logs/              local server logs
  cache/downloads/   resumable runtime download parts
```

Set `dataDir` to an absolute path in settings to keep data elsewhere. `mode` is `local` by default; `remoteUrl` is the remote base URL and `timeoutSec` is the request timeout in seconds. The panel persists these settings. The local control API binds to loopback.

## Agent tools

- `local_imagegen_status`: show mode, endpoint reachability, installed checkpoints/LoRAs, runtime and server state.
- `local_imagegen_models`: inspect local model/runtime state. Legacy model download and delete operations are disabled.
- `local_imagegen_generate`: text-to-image or image-to-image generation; accepts the documented prompt and sampling options.

## Migration

1. Update the plugin source/package in place through your normal DSH bundle workflow.
2. Keep the existing `data/models/` directory and its files. The plugin scans it for compatibility alongside the new `data/checkpoints/` directory; when names collide, the new checkpoint directory takes precedence.
3. Put any newly acquired checkpoint in `data/checkpoints/` and LoRAs in `data/loras/`.
4. Existing local settings continue in local mode unless `mode` explicitly says `remote`. To migrate to remote, enter and test the address before saving.

## License

Plugin code is MIT licensed. Runtime builds and model weights have separate licenses. Review model terms before use or redistribution.
