# 架构与契约

本实现采用 React Native MVVM + 本地 Expo Module。产品需求依据[飞书文档 435 版](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)，当前交付范围为一个连接真实原生能力的 AR 技术编辑器与业务模块接口。

## 层次与依赖

```mermaid
flowchart TD
  App[App 简单入口] --> Project[ProjectListView 展示壳]
  App --> View[EditorView]
  View --> VM[EditorViewModel / ObservableViewModel]
  VM --> Adapter[SpatialRelightAdapter]
  Adapter --> Module[Expo SpatialRelightModule]
  View --> NativeView[SpatialRelightView / MTKView]
  Module --> Registry[RelightRegistry]
  NativeView --> Registry
  Registry --> Runtime[RelightRuntime]
  Runtime --> AR[SessionCoordinator / ARKit]
  Runtime --> ML[DA3Engine / Core ML]
  Runtime --> Renderer[RelightRenderer / Metal]
  Runtime --> Store[SceneStore / ImmutableSceneArchives]
  AR --> Frames[最新相机帧 / FrameExchange]
  Frames --> Renderer
  Frames --> ML
  ML --> Depth[最新完成的校准几何]
  Depth --> Renderer
```

`App.tsx` 仅切换入口和编辑器，未引入导航框架。View 负责布局、原生预览和输入；ViewModel 通过 `useSyncExternalStore` 向 React 发布稳定、不可变的类型化快照。生产依赖注入实际 `SpatialRelightAdapter`，测试替身只存在于测试文件。

源码采用层优先的 MVVM 目录，每层内部按业务模块分组：

```text
src/
├── views/                 # editor、project 的页面组件
├── viewmodels/            # 页面状态与操作编排，测试与对应 ViewModel 同目录
├── models/                # project、preset、auth、community、translation、assets、sync
│   └── shared/lighting.ts # 跨业务共享的灯光 DTO
├── core/                  # BusinessDependencies：业务服务依赖组装契约
└── shared/                # 颜色工具与 ObservableViewModel 基类
```

业务 Model 契约位于 `src/models/*/contracts.ts`，只依赖普通 DTO 或其他业务契约，不依赖 React、React Native、Expo 或原生渲染模块。`src/core/BusinessDependencies.ts` 统一声明未来服务依赖；当前未注册业务服务提供者。

| 模块 | 当前接口 | 尚未接入的能力 |
| --- | --- | --- |
| Project | Project / 不可变 LightingRevision / ARMap DTO；Repository；ProjectList observable 展示壳 | 项目事务、head 冲突检查、文件引用与同步队列联动 |
| Preset | Preset / 不可变 PresetRevision / 可移植 LightIntent DTO；Repository | 个人模板读取、现场提取与导入 |
| Auth | 按工作区隔离的 restoring / signedOut / signedIn 会话；AuthService | 安全凭据适配、登录、退出与账号切换隔离 |
| Community | 社区模板 DTO；browse / fetchRevision / publish 接口 | 社区检索与发布；个人导入和应用分别处理 |
| 光源转译 | LightTranslationService.resolve / extract / translateColor；坐标/颜色/能力 DTO | 纯运算转译模板相对坐标、图片坐标和世界坐标；缺参考返回 missingReference |
| Assets | Asset / LocalAsset / ModelWeights DTO；AssetRepository | 持久素材导入、上传、资产 URI 解析与删除 |
| Sync | SyncOperation / 冲突/回执 DTO；队列与 SyncService | 资产优先、按 opId 幂等提交与冲突保留历史 |

业务灯光契约使用按 `space` 区分的 pose：`arWorld.positionM` 是米，`imageUV` 使用 `u/v/zPreview`。模板存可移植意图，项目的 LightingRevision 存完整现场快照；`resolve` 缺少主体、尺度或地图参考时不得猜测位置。光源转译是纯运算服务；颜色转换保留 RGB 或色温输入语义，原生快照保存解析后的线性 RGB 与转换版本。当前业务转译接口没有提供者，技术演示仅实现 UI sRGB 到原生线性 RGB 的直接输入转换。

## 原生桥接

公共 TypeScript 契约在 `modules/spatial-relight/src/types.ts`。原生模块由 `requireNativeModule('SpatialRelight')` 获取；原生 View 由 `requireNativeViewManager('SpatialRelight')` 获取。二者按 `sessionId` 查找同一个 `RelightRegistry` 中的运行时。JS 不持有 ARSession、模型、相机帧或 GPU 纹理句柄。

| API | 契约与效果 |
| --- | --- |
| `getCapabilities()` | 报告实际 AR 支持、模式、光源/颜色限制与计算策略 |
| `openScene({projectId, mode, sourceAssetId?, mapId?})` | 创建新 session；当前仅支持 `mode: 'ar'`，恢复时传原生存档 `mapId` |
| `startScene(ctx)` / `getState(ctx)` | 启动场景 / 读取权威完整状态；读取用于恢复调用方的状态认知 |
| `applyDraft(ctx, draftSeq, lights)` | 返回 `applied` 或 `superseded` 及完整状态；顺序号阻止旧草稿覆盖新草稿 |
| `selectCalibration(ctx, point, viewportRevision)` | 使用指定预览版本中的归一化点选择校准平面 |
| `placeOrMoveLight(ctx, lightId, point, viewportRevision)` | 使用 AR 平面点击放置或移动唯一光源 |
| `captureSnapshot(ctx, expectedDraftSeq, expectedStateRevision)` | 检查捕获条件与版本，写入不可变原生演示存档 |
| `suspendScene(ctx)` / `resumeScene(ctx)` | 暂停 / 恢复相机、推理与渲染工作 |
| `closeScene(sessionId)` | 关闭并释放该 session；可重复调用 |
| `getLastDemoSnapshot()` | 读取本机最近演示存档或返回 `null` |

`ctx = {sessionId, sceneEpoch, requestId}`。点击点为 `{x, y}`，范围 0–1；`viewportRevision` 防止旋转/布局变更后的旧点击落到错误坐标。View 的 `renderMode` 为 `camera | relight | depth | normals`，`interactionMode` 为 `calibrate | light`。原生 View 的点击直接进入相同运行时，随后用完整状态通知 JS。

模块事件 `onStateChanged`、`onLightChanged`、`onGeometryState` 均携带完整 `SessionState`；`onError` 携带结构化 `code/message/recoverable` 及可选 session/epoch/request 标识。View 另有 `onPreviewReady({sessionId,viewportRevision})` 与 `onViewError`。预览就绪不代表模型、追踪、几何或保存就绪。

状态包括 session/epoch、`eventSeq`、`stateRevision`、`appliedDraftSeq`、生命周期、预览与 viewport 版本、模型状态、AR tracking/mapping、校准选择、几何状态、光源与 `canSave`。JS 丢弃其他 session、旧 epoch、旧 revision 或旧事件；内部原生 `processingEpoch` 还会使暂停/关闭前排队的帧、推理和渲染完成回调失效。

## 光源、草稿与颜色

`LightDraft` 的 `pose.positionM` 是发光点在 AR 世界坐标中的米制位置。原生 `LightSnapshot` 额外返回平面基准位置 `basePositionM` 和 `heightM`。高度控件使用 `positionM.y = basePositionM.y + heightM`，不会把世界坐标 y 误当成离地高度。

当前仅支持一个 `arWorld` 点光源、RGB、单位方向四元数 `[0,0,0,1]`。`imageUV`、色温、多灯与非单位方向出现在未来 DTO 中，但原生能力明确拒绝这些请求。UI 高度范围 0–3 m，强度范围 0–4 倍。

UI 十六进制颜色采用 sRGB 编码。`src/shared/color.ts` 按 sRGB 分段传递函数解码，再把线性 RGB 写入 `colorInputRGB`；原生按线性 sRGB 使用和归档，并返回 `colorLinearRGB` / `colorTransformVersion: 'linear-srgb-v1'`。相机自身的 YCbCr/色彩元数据转换在 GPU 渲染与预处理中完成，独立于 UI 颜色输入。

ViewModel 即时发布滑动草稿并合并短时更新，串行提交最新草稿；旧命令完成不能覆盖更新的本地输入。滑动结束会提交最终值，保存先等待全部最新草稿应用，再传入期望草稿号与状态版本。原生手势或 anchor 更新移动基准点时，待提交的灯高/颜色会随新基准重算。原生周期状态不会覆盖用户尚未应用的部分颜色输入。

## 相机、推理与显示

`ARSessionDelegate` 发布最新相机帧及姿态/平面状态。`MTKView.draw(in:)` 在显示回调读取 `FrameExchange` 的最新状态并提交 Metal 工作；AR 回调不承担显示渲染。共享锁只保护小型快照，推理与 GPU 工作在锁外进行。

相机预处理使用 Metal，把带色彩元数据的相机图像转换到模型 RGB 输入，保持完整视野和方向关系。`CameraModelMapping` 记录 model→image 变换与有效内容区域，补边不参与几何。相机空间、模型空间、预览方向与世界重投影使用各自明确的变换。

DA3Engine 异步执行，至多一个推理在途，使用最新帧策略而不积压整段视频。输入 GPU 写入完成后开始 Core ML；后续显示不等待本次推理，直接使用最新完成且仍有效的几何。默认 `.cpuAndNeuralEngine` 为计算策略，不构成全网实际运行在 ANE 或达到某帧率的证明。

DA3 depth 是相对直接深度，confidence 是 `exp(logit)+1`。几何层利用选中 AR 平面的对应点进行米制深度校准，发布有效表面。Metal 用当前相机姿态重投影世界表面，再合成补光或显示深度/法线；追踪、校准或深度失效时不能继续使用过期几何冒充有效补光。

## 保存、恢复与生命周期

原生演示存档位于应用 Application Support 下 `SpatialRelight/Maps/<mapId>/`，包含安全归档的 ARWorldMap、灯光快照与可选参考 JPEG；独立 `latest-demo.plist` 记录最近存档。每次保存发布新目录，已有 mapId 不覆盖。快照 `schemaVersion: 1` 包含 `mapId/lights/appliedDraftSeq/stateRevision/createdAt/referenceImageUri?/mapAssetRefs`；引用标识采用 `relight-map://`，当前只供原生本地存档使用。

这些原生 blob 与业务 `ProjectRepository` 分开。后续项目持久化需要真实 Repository 和 Assets 提供者来存储文档、解析资产引用及协调版本；当前保存按钮不会伪造业务项目保存成功。

恢复操作先关闭旧 session，用存档 mapId 创建新 session，呈现原场景参考图，等待 AR 重定位并重新选择校准面。地图能解码不代表当前环境已匹配；保存可用性以原生 `canSave` 和捕获时版本检查为准。

Editor 的挂载订阅与未完成的 `openScene` 属于同一代生命周期。StrictMode 重新挂载或用户返回时会取消订阅、清理定时草稿并关闭 session；较晚创建成功的孤立 session 也会被关闭。前后台操作串行暂停/恢复，退出时原生关闭相机和后续工作。所有运行错误向界面展示，生产层不存在假相机帧或伪成功实现。

支持 AR 的设备在原生 View 通知预览绑定完成、读取到权威 `previewReady` 状态后才调用 `startScene`；重复布局事件不会重复启动。不支持 AR 的模拟器仍创建 `created` session 并挂载真正的原生 View，以检查桥接、资源和模型状态；界面保持“不支持 AR”，不会调用 `startScene` 或生成假帧。
