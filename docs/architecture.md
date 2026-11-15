# 架构与契约

本实现采用 React Native MVVM + 本地 Expo Module。产品需求依据[飞书文档 435 版](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)，当前交付包括 AR 技术编辑器，以及 SQLite 项目/版本/素材、个人模板库和第四批账号/HTTP/同步/社区服务。原生真机验收状态见验证记录与第二批交接说明。

## 产品入口与同仓库集成（2026-11-14）

产品界面在 `LightStudioRN/src/app`，根目录 `pnpm start` / `pnpm ios` 调用该 Expo Router 应用。
它通过仓库内 `src/integration/mobile.ts` 和 `cloud.ts` 使用原来的业务层、`src/features`、
`src/infrastructure` 和 `modules/spatial-relight`。不需要第二份 checkout 或 link 脚本。
根目录 `App.tsx` / `ios/Relight.xcworkspace` 保留为原生技术演示与宿主测试入口，使用 `pnpm demo:start` / `pnpm demo:ios`。

后端延续原 main 的 DTO、features 和原生适配边界。新增产品前端采用 Router + React Context：
`studio/store.tsx` 集中编排账号、项目和资料库，尚未完全按原来的 View / ViewModel 拆分。
AR 编辑仍复用 `EditorView` / `EditorViewModel`。产品路由不应另建数据库、重复原生 Runtime 或绕开业务契约；
后续状态拆分应逐功能迁入可测试的 ViewModel，不需要再复制一套业务层。

## 层次与依赖

```mermaid
flowchart TD
  App[App 简单入口] --> Project[ProjectListView 项目列表]
  App --> View[EditorView]
  View --> VM[EditorViewModel / ObservableViewModel]
  VM --> Adapter[SpatialRelightAdapter]
  Adapter --> Module[Expo SpatialRelightModule]
  View --> NativeView[SpatialRelightView / MTKView]
  Module --> Registry[RelightRegistry]
  NativeView --> Registry
  Registry --> Runtime[RelightRuntime]
  Runtime --> AR[SessionCoordinator / ARKit]
  Runtime --> ML[深度调度 / 最新帧后台工作]
  Runtime --> Renderer[RelightRenderer / Metal]
  Runtime --> Store[SceneStore / ImmutableSceneArchives]
  AR --> Frames[最新相机帧 / FrameExchange]
  Frames --> Renderer
  Frames --> ML
  ML --> Sensor[支持设备的原始 sceneDepth]
  ML --> CoreML[DA V2 / DA3 · Core ML]
  ML --> WebGPU[Demo 的 DepthART Small / Base · TypeGPU]
  CoreML --> Mono[自动或手选平面拟合]
  WebGPU --> Mono
  Sensor --> Depth[最新有效米制几何]
  Mono --> Depth
  Depth --> Renderer
```

`App.tsx` 仅切换入口和编辑器，未引入导航框架。View 负责布局、原生预览和输入；ViewModel 通过 `useSyncExternalStore` 向 React 发布稳定、不可变的类型化快照。生产依赖注入真实 SpatialRelightAdapter 和 LocalStore；内存 Mock 只供独立开发样例和测试，不接入 App。

业务 Model 契约位于 `src/features/*/models/contracts.ts`，只依赖普通 DTO 或其他业务契约，不依赖 React、React Native、Expo 或原生渲染模块。`src/core/BusinessDependencies.ts` 统一声明未来服务依赖；当前注册 LocalStore 的项目、工作区、素材、个人模板服务与转换校验边界；真实转换算法待负责人注入；账号/云同步/社区已接上本机 HTTP 服务，真实 Apple/iPhone/外部部署待验收。

| 模块 | 当前接口 | 尚未接入的能力 |
| --- | --- | --- |
| Project | SQLite Repository、项目/历史列表、恢复准备、事务与 head 冲突检查 | 真机保存/恢复验收 |
| Preset | SQLite 个人库、不可变版本、导入/改名/删除、提取与应用调用接入 | 真实参考采集和算法联调 |
| Auth | Apple/SecureStore 适配、服务端验签和会话、账号工作区与旧请求隔离 | Apple 开发者配置和真机验证 |
| Community | HTTP 检索/读取/发布、导入个人库，严格不传私人地图 | 真实服务器与真机联调 |
| 光源转译 | 可注入的 LightTranslationService，输入/输出和能力校验；缺参考返回 missingReference | 负责人提供真实空间/颜色算法 |
| Assets | 持久文件、上传/下载、SHA-256/大小校验、授权读取 | 跨设备原生地图导入、自动文件回收 |
| Sync | 固定 outbox、FIFO/租约/重试、幂等回执、远端冲突及双方历史合并 | 外部部署与多设备真机验收 |

业务灯光契约使用按 `space` 区分的 pose：`arWorld.positionM` 是米，`imageUV` 使用 `u/v/zPreview`。模板存可移植意图，项目的 LightingRevision 存完整现场快照；`resolve` 缺少主体、尺度或地图参考时不得猜测位置。光源转译是纯运算服务；颜色转换保留 RGB 或色温输入语义，原生快照保存解析后的线性 RGB 与转换版本。当前业务转译接口没有提供者。编辑器支持 RGB 与原生色温解析。

## 原生桥接

公共 TypeScript 契约在 `modules/spatial-relight/src/types.ts`。原生模块由 `requireNativeModule('SpatialRelight')` 获取；原生 View 由 `requireNativeViewManager('SpatialRelight')` 获取。二者按 `sessionId` 查找同一个 `RelightRegistry` 中的运行时。JS 不持有 ARSession、模型、相机帧或 GPU 纹理句柄。

| API | 契约与效果 |
| --- | --- |
| `getCapabilities()` | 报告实际 AR 支持、`supportsSceneDepth`、模式、光源/颜色限制与模型计算策略 |
| `openScene({projectId, mode, sourceAssetId?, sourceUri?, mapId?, depthModel?})` | AR 恢复传原生存档 `mapId`；省略 `depthModel` 时支持设备用原始 `sceneDepth`，普通设备用 DA V2。显式模型强制单目。图片模式传原图资产 ID，可提供已解析的本机 URI，默认仍用 DA V2 |
| `setDepthModel(ctx, model)` | 同一会话强制使用 `daV2Small` / `da3`，包括支持 LiDAR 的设备；清除旧深度，从完整状态读取实际来源与加载状态 |
| `useDeviceDepth(ctx)` | 恢复设备默认来源：AR 优先原始 `sceneDepth`，不支持时用 DA V2；图片仍用 DA V2 |
| `resumeAutomaticCalibration(ctx)` | AR 解除手动区域锁定，失效旧深度并恢复自动选面；图片不使用区域校准 |
| `startScene(ctx)` / `getState(ctx)` | 启动场景 / 读取权威完整状态；读取用于恢复调用方的状态认知 |
| `applyDraft(ctx, draftSeq, lights)` | 返回 `applied` 或 `superseded` 及完整状态；顺序号阻止旧草稿覆盖新草稿 |
| `selectCalibration(ctx, point, viewportRevision)` | 单目 AR 使用指定预览版本中的归一化点选择并锁定区域，丢失后也不自动解锁；原始传感器模式返回 `SENSOR_DEPTH_NO_CALIBRATION` |
| `placeOrMoveLight(ctx, lightId, point, viewportRevision)` | AR 在追踪正常、恢复完成且 raycast 命中时放置或移动指定 ID 的光源，无需等待校准或深度；未命中保留放置意图 |
| `aimLight(ctx, lightId, point, viewportRevision)` | 按命中目标调整指定光源方向，AR 同样不依赖深度校准 |
| `captureSnapshot(ctx, expectedDraftSeq, expectedStateRevision)` | 检查捕获条件与版本；AR 归档地图和灯，照片返回含原图资产 ID 的灯光快照 |
| `suspendScene(ctx)` / `resumeScene(ctx)` | 暂停 / 恢复相机、推理与渲染工作 |
| `closeScene(sessionId)` | 关闭并释放该 session；可重复调用 |
| `getLastDemoSnapshot()` | 读取本机最近演示存档或返回 `null` |

`ctx = {sessionId, sceneEpoch, requestId}`。点击点为 `{x, y}`，范围 0–1；`viewportRevision` 防止旋转/布局变更后的旧点击落到错误坐标。View 可显示原图、补光、深度、法线与 Demo 校准视图。手势按 `interactionMode` 和 `activeLightId` 选择区域、放置/移动或瞄准，新增时由 `placementKind` 指定灯型。AR 首次进入默认使用 `light` 交互，首次点击目标即可放置点光源。手动区域入口与解锁留在 Demo 单目校准页；LiDAR 该页显示传感器深度且不把点击用作校准。原生 View 的点击直接进入相同运行时，随后用完整状态通知 JS。

模块事件 `onStateChanged`、`onLightChanged`、`onGeometryState` 均携带完整 `SessionState`；`onError` 携带结构化 `code/message/recoverable` 及可选 session/epoch/request 标识。View 另有 `onPreviewReady({sessionId,viewportRevision})` 与 `onViewError`。预览就绪不代表模型、追踪、几何或保存就绪。

状态包括 session/epoch、`eventSeq`、`stateRevision`、`appliedDraftSeq`、生命周期、预览与 viewport 版本、AR tracking/mapping、光源与 `canSave`。深度状态使用 `depthSource: sceneDepth | daV2Small | da3 | depthartSmall | depthartBase` 表示实际选择、`depthSelection: deviceDefault | forcedModel` 表示选择方式、`depthStatus: preparing | available | waiting` 表示准备/可用/等待恢复；`supportsSceneDepth` 是设备能力，不能用 `depthModel` 推断正在运行单目模型。`modelState/modelMessage` 与兼容的 `geometryStatus/geometryMessage` 继续提供来源准备和几何失败信息。区域状态有 `calibrationMode: automatic | manualLocked`、`calibrationSelected`、`candidateCount` 和可选 `calibrationRegionId`。

JS 按 session/epoch 隔离会话，分别按 `eventSeq` 接受观察状态、按 `stateRevision/appliedDraftSeq` 接受灯光状态，避免旧返回覆盖更新的本地草稿。内部原生 `processingEpoch`、深度消费 revision 与来源 generation 使暂停、关闭、换模型和解锁之前的后台结果失效。自动选面、来源切换、几何状态与性能事件不增加灯光的 `stateRevision` 或 `appliedDraftSeq`。

AR 和图片共用原生 Renderer。图片在 EXIF 转正后计算相对深度，用 imageUV 和独立的 zPreview 放灯，按原图和模型复用几何。灯光提交与锚点修正更新 stateRevision；状态事件另以 eventSeq 排序，降频的 onMetrics 通知 RN 当前性能。诊断包含 FPS、覆盖率、`inferenceBackend`、当前来源代际的 `successfulPredictionCount`（LiDAR 为 0），成功推理的 `inferenceMilliseconds` 独立于校准和网格是否通过，以及可选的 `firstDepthReadyMilliseconds` 和 `lastRegionSwitchMilliseconds`；未发生首次可用或换面时省略相应耗时。

## 光源、草稿与颜色

`LightDraft` 的 `pose.positionM` 是发光点在 AR 世界坐标中的米制位置。原生 `LightSnapshot` 额外返回平面基准位置 `basePositionM` 和 `heightM`。高度控件使用 `positionM.y = basePositionM.y + heightM`，不会把世界坐标 y 误当成离地高度。

每个场景最多同时启用 8 盏灯。点光、面光与聚光的照度在线性空间累加，然后统一压缩高光。面光为单侧矩形发射面，聚光在内外锥之间插值。方向四元数将灯局部 −Z 变换到场景方向。色温范围 2700–8000 K，强度 0–4 倍。

UI 十六进制颜色采用 sRGB 编码。`src/shared/color.ts` 按 sRGB 分段传递函数解码，再把线性 RGB 写入 `colorInputRGB`；原生按线性 sRGB 使用和归档，并返回 `colorLinearRGB` / `colorTransformVersion: 'linear-srgb-v1'`。相机自身的 YCbCr/色彩元数据转换在 GPU 渲染与预处理中完成，独立于 UI 颜色输入。

ViewModel 即时发布滑动草稿并合并短时更新，串行提交最新草稿；旧命令完成不能覆盖更新的本地输入。滑动结束会提交最终值，保存先等待全部最新草稿应用，再传入期望草稿号与状态版本。原生手势或 anchor 更新移动基准点时，待提交的灯高/颜色会随新基准重算。原生周期状态不会覆盖用户尚未应用的部分颜色输入。

## 相机、推理与显示

`ARSessionDelegate` 发布最新相机帧及姿态/平面状态。`MTKView.draw(in:)` 在显示回调读取 `FrameExchange` 的最新状态并提交 Metal 工作；AR 回调不承担显示渲染。共享锁只保护小型快照，推理与 GPU 工作在锁外进行。

单目路径的相机预处理使用 Metal，把带色彩元数据的相机图像转换到模型 RGB 输入，保持完整视野和方向关系。`CameraModelMapping` 记录 model→image 变换与有效内容区域，补边不参与几何。相机空间、模型空间、预览方向与世界重投影使用各自明确的变换。

深度引擎异步执行，至多一个处理任务在途并保留一个可替换的最新帧，按正常/温控状态限流。DA V2 和 DA3 在输入 GPU 写入完成后开始 Core ML 推理，使用 `.cpuAndNeuralEngine` 策略。DepthART 在 WebGPU 计算通道内依次执行预处理和网络推理。显示端直接使用最新完成且仍有效的几何。

AR 设备默认来源通过 `ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)` 判断。支持设备启用原始 `sceneDepth`，不加载 Core ML、不做模型预处理或预测。后台读取与 RGB 同一 ARFrame 的深度和置信度，各自遵守实际行跨度，用同帧内参、图像方向和位姿直接重建米制网格。无数据时等待同一传感器恢复，不回退到单目。

产品入口、照片与旧调用在普通 AR 设备默认用 Apple DA V2 Small；显式 `depthModel` 或 `setDepthModel` 在任何设备强制所选单目模型。V2 从单通道 FP16 图像读取相对逆深度，用 AR 平面拟合 `1/Z = a·d + b`。DA3 depth 是相对直接深度，confidence 是 `exp(logit)+1`，其米制校准拟合 scale。自动路径筛选视野内、投影充足的 36 厘米区域；V2 需要远近跨度，DA3 允许正视平面。每次最多验证三块候选，共享同一次推理与全图准备，在投影包围框内拟合，仅胜者建立一次网格。首个成功即发布；当前区域拟合成功优先，替代区域连续两次通过才原子接替。手动选择后锁定，直到明确调用 `resumeAutomaticCalibration`。

技术 Demo 的根 `index.ts` 显式注册 TypeGPU loader，`openScene` 通过 `depthProfile: 'depthartDemo'` 选择普通设备默认 DepthART Small；支持 LiDAR 的设备默认仍为原始 sceneDepth。产品 LightStudioRN 的依赖图不导入 WebGPU runtime，默认和可见模型保持原样。技术 Demo 可分别切换 Small/Base/DA V2/DA3 与 classic/typegpu 外观；外观变化不切模型、不重跑推理或修改灯光文档。

DepthART 固定使用 TypeGPU 0.12.6、unplugin-typegpu 0.12.4 与 react-native-webgpu 0.21.2（Dawn/Metal），Small/Base balanced 权重固定在 `913a7c13ddfbd48549279555d1db98172e8e5e0d`。相机输入只通过保留的同帧 CVPixelBuffer 原生句柄导入，JS 不接收 RGB 像素数组。原生 `CameraModelMapping.fullFrame` 移除 viewport crop 后按完整传感器方向 letterbox；同一变换和有效区用于 TypeGPU 预处理及 Swift 重建。GPU 输出 HWC4 二进制直接交给 Swift，保留 signed relative disparity，用 `1/Z = a·d + b` 自动校准；不使用网页显示用的百分位归一化或伪造置信度。设备/着色器不可用显示失败，用户可手动切回 CoreML。一个原生任务在途、一个最新帧等待，切换/暂停取消未借出的旧任务，已借出的同帧句柄保留到精确 work ID 回执；关闭时有专用 drain 回执通道，旧结果不能发布。

单目输出在米制校准之后，按同帧内参和相机位姿重投影上一份深度。只在两帧同一表面、深度接近且支持完整时进行自适应历史混合，再生成网格法线。新遮挡、缺测、模型/会话/选面连续性变化及间隔超过 800 毫秒均拒绝旧历史。诊断事件带有深度年龄和当前有效强度。

切换来源失效旧几何，保留灯锚点和手动锁定；语义变化时更新 ARSession 配置但不重置追踪。来源选择只在当前会话生效，重开回到设备默认。照片保留原来的 DA V2 默认、两模型缓存与相对深度行为。Metal 用当前相机姿态重投影世界表面，再合成补光或显示深度/法线；最后有效 AR 深度在正常温控下按 500–650 毫秒时效淡出，高温限流时按 800–950 毫秒淡出。推理调度、显示和状态回传共用这套时序，过期后等待有效数据。详细来源、选面和诊断约定见[自动 AR 深度说明](automatic-ar-depth.md)。

## 保存、恢复与生命周期

原生演示存档位于应用 Application Support 下 `SpatialRelight/Maps/<mapId>/`，包含安全归档的 ARWorldMap、灯光快照与可选参考 JPEG；独立 `latest-demo.plist` 记录最近存档。每次保存发布新目录，已有 mapId 不覆盖。新写快照 `schemaVersion: 2`，兼容读取 v1。AR 快照包含 `mapId/lights/appliedDraftSeq/stateRevision/createdAt/referenceImageUri?/mapAssetRefs`；引用标识采用 `relight-map://`，当前只供原生本地存档使用。

正式项目通过 ProjectEditorSession 在捕获后提交 LocalStore；资产、地图、版本、head 和可选队列处于同一 SQLite 事务。演示入口仍只保存原生演示存档。

恢复操作先关闭旧 session，用存档 mapId 创建新 session，呈现原场景参考图并等待 AR 重定位和灯锚点恢复。恢复完成后可放置/移动灯，深度按设备默认来源自动准备；历史灯光应用与保存不等待手选区域或几何校准。地图能解码不代表当前环境已匹配；保存仍要求地图、追踪及版本屏障满足条件，以原生 `canSave` 和捕获时版本检查为准。

Editor 的挂载订阅与未完成的 `openScene` 属于同一代生命周期。StrictMode 重新挂载或用户返回时会取消订阅、清理定时草稿并关闭 session；较晚创建成功的孤立 session 也会被关闭。前后台操作串行暂停/恢复，退出时原生关闭相机和后续工作。所有运行错误向界面展示，生产层不存在假相机帧或伪成功实现。

支持 AR 的设备在原生 View 通知预览绑定完成、读取到权威 `previewReady` 状态后才调用 `startScene`；重复布局事件不会重复启动。不支持 AR 的模拟器仍创建 `created` session 并挂载真正的原生 View，以检查桥接、资源和模型状态；界面保持“不支持 AR”，不会调用 `startScene` 或生成假帧。

第二批实现与 Mac 依赖安装、文件失败语义及待验收范围见 [第二批交接](business/milestone-ii.md)。

第三批模板服务与注入方式见 [第三批交接](business/milestone-iii.md)。个人模板只存可移植意图；应用不推进项目 head，原生确认并捕获保存后才写项目新版本及 sourcePresetRevisionId。

## 账号与云端

第四批通过 AccountService 绑定独立账号 LocalStore 和请求租约；切换时失效旧请求，未登录资料不自动迁入账号。App 仅在配置 API origin 后显示实际登录入口。
Node 服务独立运行并使用另一份 SQLite + 私有 objects 目录。HTTP 鉴权从 opaque session 得到账户，项目载荷不包含凭据或本地定位路径。
同步操作与本机保存同事务固定载荷，上传依赖文件后提交；服务端持久保存操作指纹/回执并比较 baseRemoteVersion。冲突解决保留双方不可变历史，另排新操作。详见 [第四批交接](business/milestone-iv.md)。
