# 双深度模型来源与构建

应用默认使用 Apple 官方 **Depth Anything V2 Small Float16**，保留 DA3-Small 对照。两个模型使用同一条有界推理调度链路：一个在途请求、一个可替换最新帧；切换时先失效旧预测/几何并释放旧模型，再加载新模型，始终请求 `.cpuAndNeuralEngine`。

| 原生 ID | 包 | 输入 | 输出 | 米制校准 |
| --- | --- | --- | --- | --- |
| `daV2Small`（默认） | `DepthAnythingV2SmallF16.mlpackage` | RGB 518×392 | `depth`：GRAYSCALE_FLOAT16 图像，仿射 disparity，无 confidence head | 每帧拟合 `1/Z = a*d + b` |
| `da3` | `DA3Small.mlpackage` | RGB 336×252 | depth/confidence MLMultiArray，相对直接深度 | 原有稳健尺度拟合 |

V2 包来自 [Apple 官方 Hugging Face 仓库](https://huggingface.co/apple/coreml-depth-anything-v2-small/tree/cfef6f6f2a70783dedc0bfae40cecbc2052285d3)，固定 revision `cfef6f6f2a70783dedc0bfae40cecbc2052285d3`，不重新转换、不修改包。实际模型输入和输出约束为 518×392；上游 model card 的评估段落写有不同尺寸，运行时以包内约束和本地 manifest 为准。下载脚本逐文件读取固定 revision 的 `resolve` URL，完整文件集合及 SHA256 固定于 `DepthAnythingV2SmallF16.manifest.json`。上游该 revision 没有单独 LICENSE 文件，model card 声明 `apache-2.0`；归属、声明来源及 Apache-2.0 全文保留在 `LICENSE-DA-V2.txt`。

V2 原生读取按 CVPixelBuffer `bytesPerRow` 逐行解码 Float16，不假定连续行，不做可视化量化；合法零 disparity 保留，非有限值/负值和 letterbox 通过独立 validity mask 排除。V2 不使用 DA3 confidence 分位数。AR 平面校准在每帧重估尺度和偏移，无跨帧缓存；正对平面缺乏距离变化时明确拒绝不可辨识的拟合，需斜拍选中的平面。DA3 的 confidence 保留原有正分数门控，不能解读为概率。

从仓库根目录准备**两个**模型：

```sh
gh auth status
pnpm models:fetch
# 或从 LightStudioRN 目录运行
npm run models:fetch
# 单独准备一个模型；可指定独立安装路径
python3 tools/fetch_model.py --model daV2Small
python3 tools/fetch_model.py --model da3 --destination /tmp/DA3Small.mlpackage
```

默认无参命令等价于 `--model all`；兼容旧 CLI：仅提供 `--destination /path/model.mlpackage` 而省略 `--model` 时仍下载 DA3。显式 `--model all` 不能和 `--destination` 混用。V2 公开下载使用 Python 3 标准库和系统 `curl`（验证 HTTPS 与重定向，使用系统信任证书，不关闭 TLS 校验）；DA3 私有发布需要已登录并有仓库读取权限的 GitHub CLI。两者均在临时目录验证全部 SHA256，再在目标同卷的私有临时目录复制和复验，最后用 exclusive rename 原子发布；失败不会留下目标半成品，并发安装若已发布相同校验包则接受，错误包（含空目录）始终保留并报错。已有正确包只校验，已有错误包保留并报错，网络失败不会使用占位模型。权重由 Git 忽略，podspec 同时打包两个模型、清单和许可；安装后重新执行对应宿主的 Pods 安装再构建。

原生 `openScene` 省略 `depthModel` 时，AR 在支持设备优先使用原始 `sceneDepth`，普通设备默认 `daV2Small`；照片仍默认 `daV2Small`。显式 `depthModel` 或 `setDepthModel` 强制所选单目模型。设备默认、自动选面和诊断约定见[自动 AR 深度说明](../../../../../docs/automatic-ar-depth.md)。`setDepthModel(ctx, model)` 通过完整 native state 发布 `depthModel`、`modelState` 及 `modelMessage`，切换传感器语义时会更新 ARSession 配置但不重置追踪；不修改手动锁定、灯光、预览模式或 scene identity。新场景重新使用设备默认，不持久化上个编辑器的选择。加载失败保留选择并报告真实错误，不自动回退。

## DA3 固定私有发布

DA3 输入 Core ML ImageType 先除以 255，再在模型图内执行一次 ImageNet 标准化；depth 既不是逆深度，也不是米。confidence 为 `exp(logit)+1`，不是归一化概率。

模型包不提交 Git。当前下载位置属于应用自己的私有仓库，与来源仓库独立：

| 项目 | 固定值 |
| --- | --- |
| 仓库 | `Eason-Ruan/relight-app` |
| Release tag | `models-da3-small-v1` |
| 资产 | `DA3Small-336x252.mlpackage.zip` |
| ZIP 字节数 | 45,677,847 |
| ZIP SHA256 | `bc9129d00abfbca5a74695af5a2281c2bf4362b1a38f5a74e506c165a77b680b` |
| 下载元数据 | `tools/model-release.json` |
| 安装目标 | `modules/spatial-relight/ios/Resources/Models/DA3Small.mlpackage` |

从仓库根目录运行：

```sh
gh auth status
pnpm models:fetch
```

下载需要 Python 3 标准库、GitHub CLI 及该私有仓库的读取权限，不需要 PyTorch 或 Core ML 转换环境。脚本使用 `gh` 的登录身份，不在代码中保存访问 token。它先在临时目录检查 ZIP 哈希，再拒绝越界路径、重复/大小写冲突条目、符号链接、特殊文件和非预期文件，并按 `DA3Small.manifest.json` 校验完整文件集合及每个文件的 SHA256，最后安装到目标目录。

已有正确模型时直接返回。已有不匹配或损坏的模型时保留文件并退出；开发者确认后自行移走，再重新下载。私有 Release 无权限或资产不存在时会明确失败，不使用占位模型。

## 来源与许可

应用迁移基线为 [Eason-Ruan/TypeGPU-relighting · e8ccdaa7](https://github.com/Eason-Ruan/TypeGPU-relighting/tree/e8ccdaa7)。该基线中已经转换的 DA3 产物、manifest 和主机报告迁入本应用；本仓库的下载脚本使用上述新私有 Release。

模型原始上游为：

- 官方代码：[ByteDance-Seed/Depth-Anything-3](https://github.com/ByteDance-Seed/Depth-Anything-3)，revision `3d835ec1a5802d64a8b8b15f817a1ab54809bfe4`。
- 官方 checkpoint：[depth-anything/DA3-SMALL](https://huggingface.co/depth-anything/DA3-SMALL)，revision `e08cab65ca0ec38e7826075418411ab90cab4da3`。
- checkpoint SHA256：`364492e38a3a06d221ac75da7f6621ada3f2361cd24fde11ba79091e9f40efcf`。
- 上游代码及模型采用 Apache-2.0；许可全文保留于 `LICENSE-DA3.txt`。

固定移动端转换采用单帧尺寸、预计算位置编码、原始深度权重，导出 depth/confidence 分支，不包含多视图姿态或 ray 输出。官方 checkpoint 缺失的六个未使用辅助 ray 分支键在 manifest 中逐项记录；导出脚本要求实际深度/主干参数完整。

## 重新转换与数值验证

运行应用只需要下载固定模型。重新转换仅用于模型研究或生成候选版本，需要 macOS、Python 3.12、Git 和 `tools/requirements-model.txt` 中固定的 Python 依赖。Core ML 数值执行需要支持 Core ML 的 macOS 主机。首次转换从固定的公开 revision 下载代码及权重到 `.model-cache/`。

建议把候选产物写到独立目录，以保留下载的固定模型与清单：

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r tools/requirements-model.txt
.venv/bin/python tools/export_da3.py --output .model-cache/rebuilt/DA3Small.mlpackage
.venv/bin/python tools/validate_da3.py \
  --model .model-cache/rebuilt/DA3Small.mlpackage \
  --compute cpu-ne --output .model-cache/rebuilt/host-cpu-ne-validation.json
.venv/bin/python tools/validate_da3.py \
  --model .model-cache/rebuilt/DA3Small.mlpackage \
  --compute all --output .model-cache/rebuilt/host-all-validation.json
```

导出工具同时生成相邻 manifest，以及 `.model-cache/validation-fixtures/`。支持 `--precision fp32`；默认 FP16。未传 `--output` 时会写入应用模型目录并覆盖同名产物，因此审阅候选时应保留上述独立路径。

重新序列化可能生成不同的包内 SHA256。不得仅为让校验通过就替换固定 manifest 或 ZIP 哈希；应审阅候选模型、数值报告与真机结果，并用新的固定发布版本交付。

## 证据范围

迁入的 `DA3Small.host-validation.json` 是来源基线在 Mac 上使用 `.cpuAndNeuralEngine` 对两张官方示例图片的数值报告。报告中相对 depth 平均误差约 0.196–0.209%，p95 约 0.587–0.700%，无 NaN/Inf；通过阈值为平均误差 ≤2%、p95 ≤5%，未通过额外尺度对齐隐藏转换误差。原 manifest 记录官方 PyTorch、固定尺寸子图及 trace 在这些样本上的最大绝对误差为 0。

该历史报告没有验证本应用迁移后的相机全链路，也不证明 iPhone 的实际 ANE 分配、实时帧率或持续温控。应用默认请求 `.cpuAndNeuralEngine`；真实运行仍需在支持 ARKit 的 iOS 26+ iPhone 上验证，并结合 Instruments 观察。共享编辑器可在原图、补光、深度和法线四种预览下切换 V2/DA3；状态以原生回执/事件为准。界面没有 benchmark 面板。

模型转换的 Core ML 最低系统能力为 iOS 18；本应用自己的部署目标仍为 iOS 26.0。
