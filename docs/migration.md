# 原生能力迁移记录

需求来源为[飞书产品文档](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)的 **435 版**；代码基线为 [Eason-Ruan/TypeGPU-relighting · e8ccdaa7](https://github.com/Eason-Ruan/TypeGPU-relighting/tree/e8ccdaa7)。本仓库将原有 iOS 补光能力接入独立的 Expo / React Native 应用，以此作为后续产品实现的原生技术底座。

## 迁移范围与源代码映射

| 原有能力 / 路径 | 本仓库位置 | 处理方式 |
| --- | --- | --- |
| `apps/ios-relighting/Relight` 下的 AR 会话与平面能力 | `modules/spatial-relight/ios/AR` | 由 Runtime 管理，使用统一 session、viewport 和失效代际 |
| 原生 Core / Geometry / 帧交换 | `modules/spatial-relight/ios/Core` | 保留世界坐标、平面校准、最新帧/深度交换边界 |
| Core ML DA3 深度推理 | `modules/spatial-relight/ios/Inference` | 迁入 DA3-Small；现可在同一会话切换至默认的 Apple DA V2 Small |
| Metal 渲染与相机预处理 | `modules/spatial-relight/ios/Rendering` | 由 MTKView 显示回调驱动，方向、有效内容区域与世界重投影保持明确 |
| ARWorldMap 与灯光保存 | `modules/spatial-relight/ios/Storage` | 原生不可变地图资产及最近演示索引；与业务项目 Repository 分开 |
| 原有原生界面与控制逻辑 | `App.tsx`、`src/features/editor` | React Native View + 类型化 observable ViewModel；不依赖原来的 SwiftUI 页面 |
| 原有模型导出 / 验证工具 | `tools/export_da3.py`、`tools/validate_da3.py` | 改为本仓库路径，保留固定上游 revision 与数值验证方式 |
| 原有模型下载 | `tools/fetch_model.py`、`tools/model-release.json` | 固定下载新仓库自己的 Release，校验 ZIP 与包内 SHA256 |

Expo 原生胶水位于 `SpatialRelightModule.swift`、`SpatialRelightView.swift` 与模块 podspec；React Native 仅传递结构化控制数据与状态。原有 TypeGPU Web / WebGPU 示例继续属于来源仓库，本应用不依赖其工作区、包或本机绝对路径。

## 产品能力边界

| 范围 | 当前交付 | 后续工作 |
| --- | --- | --- |
| AR 编辑器 | 真实相机、平面校准、单灯、RGB、灯高/强度、四种预览 | 多灯、色温、方向、更多光源形态 |
| 图像模式 | 类型契约保留 `image` / `imageUV` | 输入资产、图像坐标几何与编辑流程 |
| 项目入口 | 简单入口、ProjectList 展示壳 | 真实项目资料库与产品导航 |
| 本地保存 | 原生演示 AR 地图、灯光、参考图、恢复最近存档 | 项目文档与 Assets 的完整存储关系 |
| Project / Preset / Auth / Community / 光源转译 / Assets / Sync | v435 的不可变版本、工作区会话、LightTranslationService、资产与幂等同步 DTO/接口 | 真实提供者、业务流程、参考系转译、权限、网络/离线与冲突策略 |
| 深度模型选择 | 共享 AR 编辑器提供 Apple DA V2 Small 与 DA3-Small 切换 | 真机对比两者的补光效果 |
| 诊断、导出 | 技术演示尚未提供诊断面板或成片导出 | 定义接口并接入编辑器 |

技术演示的 `projectId: 'demo'` 不对应持久项目；颜色预设按钮只提供本地 RGB 快捷输入，不构成 Preset Repository 的实现。原生返回不支持的模式时应展示错误，后续接入不得用假帧或固定成功响应替代。

## 模型供应与来源

默认的 Apple DA V2 Small 使用 Apple 发布的固定 FP16 Core ML 包，版本及文件校验见[模型说明](../modules/spatial-relight/ios/Resources/Models/MODEL.md)。DA3 使用本仓库的私有发布 [Eason-Ruan/relight-app · models-da3-small-v1](https://github.com/Eason-Ruan/relight-app/releases/tag/models-da3-small-v1)，固定资产 `DA3Small-336x252.mlpackage.zip`。发布位置、ZIP 大小与 SHA256 由 `tools/model-release.json` 记录；当前 ZIP SHA256 为 `bc9129d00abfbca5a74695af5a2281c2bf4362b1a38f5a74e506c165a77b680b`。

```sh
gh auth status
pnpm models:fetch
```

DA3 的下载流程使用 GitHub CLI 的已登录身份，在临时目录下载和解压，先检查固定 ZIP 哈希，再检查允许的目录/文件集合、无越界路径/符号链接及每个包内文件哈希。校验通过后才复制到 `modules/spatial-relight/ios/Resources/Models/DA3Small.mlpackage`。已有正确模型时直接完成校验；已有错误版本时保留原文件并退出，需开发者移走后重试。

上游官方代码与 checkpoint revision、输入输出语义、精度和每个包内文件 SHA256 保存在 `DA3Small.manifest.json`；上游 Apache-2.0 许可保存在 `LICENSE-DA3.txt`。`DA3Small.host-validation.json` 为从源代码基线迁入的主机数值验证证据，不代表本次应用迁移已完成真机 ANE、FPS 或温控验证。重新转换模型会改变序列化文件哈希，应使用独立输出目录比较和审阅，不能直接替换固定发布清单。详细命令见[模型说明](../modules/spatial-relight/ios/Resources/Models/MODEL.md)。

## 可复现环境与工程约束

固定 Node 26.11.1、pnpm 11.25.0、Expo 58.0.22、React Native 0.88.1、React 19.3.0；Ruby 3.4.11、Bundler 2.6.9、CocoaPods 1.17.0、xcodeproj 1.28.1。依赖分别由 `pnpm-lock.yaml` 和 `Gemfile.lock` 管理。Pods 必须使用本仓库的 Bundler 环境：

```sh
rbenv exec bundle exec ruby tools/install_pods.rb
```

`ios/Podfile` 默认设置 `ENTERPRISE_REPOSITORY` 为 `https://maven-central.storage-download.googleapis.com/maven2`。该镜像提供相同版本与校验值的 Maven Central 预编译包，避免下载路径随本机环境变化；React Native / Hermes 的动态 Podspec 会把源 URL 纳入校验值。`ios/Podfile.lock` 与此默认源一起固定，CI 以 `tools/install_pods.rb` 校验固定依赖；显式更换镜像时必须重新生成并审阅锁文件。

Xcode 需支持 iOS 26 SDK，并安装 `xcodebuild -downloadComponent MetalToolchain` 提供的 Metal 编译组件。最低部署版本为 iOS 26.0；仅支持 iPhone，启用竖屏和左右横屏。不要将模型 manifest 的 Core ML 最低 iOS 18 能力误当成本应用最低部署版本。

`ios/` 为本仓库自身的 Expo 原生工程。原生模块通过本地 Expo autolinking 解析 `modules/spatial-relight`，模型和编译后的 Metal library 进入模块资源包。运行需要原生开发构建，Expo Go 不包含这个模块。项目无需生成 TypeGPU 原仓库的 Xcode 工程，也无需读取原仓库模型目录。

## 验收分层

以下为验收要求，不能据此推断已经执行成功：

1. TypeScript、MVVM 行为、颜色转换、Swift 核心与下载校验分别通过对应测试；JS iOS bundle 可导出。
2. 安装固定模型及 Pods 后，Xcode simulator Debug 构建成功；验证入口和实际“不支持 AR”状态，不引入模拟相机内容。
3. 在支持 ARKit 的 iOS 26+ iPhone 上验证相机授权、扫描/校准、灯光点击位置、横竖屏与四种渲染模式。
4. 验证高度/强度滑动最终值、任意 RGB 颜色、保存版本一致性；退出后在原场景恢复、参考图、重定位和重新校准。
5. 验证前后台暂停/恢复、返回后关闭、StrictMode 未完成创建的资源清理，以及追踪丢失、模型加载失败和原生异步错误。
6. 在真机上独立测量联合负载、帧率、ANE 实际分配与持续温控；不能用主机模型耗时、算子数量或 simulator 构建代替。

当前执行记录应由实际验证输出补充，避免将源码级检查、宿主 Metal 测试、模拟器构建和真实 AR 验收混为一个“通过”。
