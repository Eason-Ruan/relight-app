# 验证记录

## 2026-11-15 · 多灯与照片补光

基线为 `feat/better-relight@3299db7`。根目录技术 Demo 和产品编辑器使用同一套 Swift Runtime 和 Metal 着色。

| 验收项 | 结果 |
| --- | --- |
| 灯光计算 | Mac 离屏 Metal 共 100 项断言通过，覆盖点光回归、混合八灯、矩形灯旋转与单侧发光、聚光锥边缘、柔和度，以及关灯后的原图像素。 |
| 契约与持久化 | 62 项 Swift 核心测试通过。业务交付检查通过，覆盖旧照片与 AR 版本、八灯上限、零灯、晚到回执、SQLite 和本机 HTTP 同步往返。 |
| 原生照片 | Release 配置的模拟器宿主通过 12 项测试。EXIF 6 测试用红蓝分区检查像素方向，并通过实际 Core ML 推理测得：首次 V2 一次，调灯和旋转不增加，首次 DA3 再增加一次，切回 V2 和在同宿主重新打开相同原图均命中缓存。替换同 ID 原图后重新推理。 |
| 发布构建 | 根目录 iPhone Release 安装包完成开发签名，并包含 V2、DA3、Metal 着色库和离线 JS。LightStudioRN 通过接入检查、类型检查、ESLint 与 iOS Hermes 导出。 |
| 界面回归 | 两台模拟器分别通过 AR 编辑器反复进出、旋转及切模型，以及从系统「文件」导入照片、添加三类灯、点击瞄准、拖动距离、保存并重开三灯项目。使用已启动的模拟器与本地图片，可运行 `bash tools/test_photo_ui.sh SIMULATOR_UDID LOCAL_IMAGE` 重现照片流程。 |
| iPhone 17 现场验收 | 已配对设备在本轮检查显示 unavailable。两个模型下的单点光、三类灯混合、八灯及八面光各 60 秒采样、八灯 30 FPS 目标、地图重定位观感和屏幕录像均待真机测量。 |

## 2026-11-14 · Spatial Relight 双模型

本轮使用根目录 `Relight` 技术 Demo。产品 `LightStudioRN` 复用相同编辑器，完成接入检查、类型检查和 ESLint。

| 验收项 | 结果 |
| --- | --- |
| 模型来源与处理 | 从空目录下载 Apple 官方 V2 FP16 和项目私有发布 DA3，两份模型通过逐文件 SHA-256 校验。Mac Core ML 实际运行 V2 和 DA3，V2 输出 518×392、每行 1088 字节。 |
| 契约与几何 | 196 项 Vitest、45 项 Swift 核心测试通过，覆盖旧调用默认值、后台切换、FP16 行跨度、有效零值、补边、两种校准及旧结果失效。架构检查通过。 |
| 原生宿主 | iOS 26.2 模拟器上 10 项测试通过，实际从资源 bundle 加载模型。省略 `depthModel` 使用 V2，显式 `da3` 选择 DA3，关闭重开回到 V2。 |
| Release 编辑器 | iPhone 17 Pro 模拟器上 1 项 UI 测试通过。三轮进入退出，四种显示模式中点击 DA3 和 V2 并等待就绪，切换后保留显示模式。 |
| iPhone Release 包 | `iphoneos` arm64 未签名构建成功。直接取 `.app` 内的两份 `.mlmodelc`，在 Mac 上分别用 `.cpuOnly` 和 `.cpuAndNeuralEngine` 加载并执行预测。V2 输出逆深度图，DA3 输出深度和置信度。 |
| iPhone 实际补光 | 已配对的 iPhone 在验收期间离线。待在同一桌面、同一盏灯下比较 V2 → DA3 → V2，观察灯位、桌沿漏光、椅腿轮廓、横移闪烁，并测量真机延迟与帧率。 |

## 迁移基线与历史验收

> 第四批补充（2026-11-05，Windows）：类型/架构检查、独立服务器编译与真实进程健康检查、156 项测试、12 项数据库设计检查通过；iOS JS/Hermes 导出通过（744 模块）。
> 账号、文件和同步使用真实 HTTP/SQLite/磁盘测试；Apple 交互仅在测试中注入，签名验证另用真实 RSA 密钥执行。
> 当前未外部部署，未运行新增 Pods/Swift/iPhone/Keychain/Docker 验收，AR 地图跨设备原生导入仍待接入。详见[第四批交接](business/milestone-iv.md)。

> 开发分支补充（2026-11-04，Windows）：第二/第三批加入了本机 SQLite、项目持久化和个人模板接入。
> 当前类型/架构检查、128 项 JS 测试、12 项数据库设计检查和 iOS JS/Hermes 导出通过。
> 详细范围见[第三批交接](business/milestone-iii.md)；下方 11 月 3 日的 Mac 原生构建/测试记录属于变更前基线，不覆盖这些新代码。
> 真实模板转换算法尚未交付，当前正向转换验证使用明确标注的测试替身。

记录日期：2026-11-03。本页记录本次迁移中已执行的检查：源码检查、模拟器/设备 Release 构建、原生宿主测试和强化后的 UI 测试已通过；真机 AR 与性能尚未验收。需求基线为[飞书文档 435 版](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)，原生来源基线为 `Eason-Ruan/TypeGPU-relighting@e8ccdaa7`。

应用构建与 iOS 宿主验证在独立 fresh clone `/Users/ruanlixin/development/relight-app` 中执行，不依赖来源仓库的本地路径。下列日志位于本次验证机器，Xcode 结果包位于该 checkout 的 `artifacts/`。

## 已执行

| 检查 | 执行入口 | 结果 | 证据范围 |
| --- | --- | --- | --- |
| TypeScript | `pnpm typecheck` | 通过 | 严格类型检查；包含原生桥接类型、MVVM、业务接口与 View |
| 架构边界 | `pnpm lint` | 通过 | 业务 Model 不引入 React/Expo/原生适配器；无原工作区或其他相机/渲染栈依赖 |
| JS 单元测试 | `pnpm test` | **21 项通过，0 失败** | ViewModel 生命周期、StrictMode 孤立 session 清理及串行创建、预览后启动、模拟器不启动 AR、前后台、事件排序、最终草稿、保存屏障、恢复、颜色转换与错误恢复 |
| Swift 核心测试 | `pnpm test:swift` 对应 SwiftPM 测试，受限环境命令见下 | **41 项通过，0 失败** | 7 项多维数组/掩码、3 项工作失效、3 项排队帧版本隔离、11 项几何、3 项不可变存档、3 项 profiler、4 项参考图映射、3 项资源解析、4 项运行版本契约 |
| 模型下载安全测试 | `python3 -m unittest discover -s tools -p 'test_*.py'` | **9 项通过，0 失败** | ZIP/包哈希与安全解压、文件集合及已有产物保留等下载边界 |
| iOS JS / Hermes 导出 | `pnpm exec expo export --platform ios --output-dir /private/tmp/relight-app-js-export` | 通过 | 650 个模块，生成一个约 1.6 MB 的 iOS Hermes bundle；这不编译原生应用 |
| Mac Metal 数值检查 | `tools/validate_renderer.swift` 编译的宿主工具，读取编译后的 `RelightShaders.metallib` | 通过 | 真正执行宿主 GPU 预处理、合成与 G-buffer pipeline；具体检查见下 |
| Fresh clone 固定模型下载 | `pnpm models:fetch` | 通过 | 从应用自己的私有 Release `models-da3-small-v1` 下载固定 ZIP，校验并安装完整模型；日志 `/private/tmp/relight-fresh-model.log` |
| 严格 Pods 安装 | `pnpm pods` / `rbenv exec bundle exec ruby tools/install_pods.rb` | 通过 | 固定依赖图与标准化 ExpoModulesCore Podspec 校验通过，`Podfile.lock` 与 `Pods/Manifest.lock` 一致；日志 `/private/tmp/relight-pods-verified.log` |
| Pods 安装完整性测试 | `rbenv exec bundle exec ruby tools/test_install_pods.rb` | **10 项通过，0 失败** | 路径标准化允许项及非预期 Podspec/依赖锁变化的拒绝边界 |
| iOS simulator Release 构建 | `xcodebuild`，`iphonesimulator`，generic simulator destination | **BUILD SUCCEEDED** | arm64 + x86_64；日志 `/private/tmp/relight-ios-release-build.log` |
| iOS device Release 构建 | `xcodebuild`，`iphoneos`，generic iOS destination | **BUILD SUCCEEDED** | arm64、未签名；日志 `/private/tmp/relight-ios-device-build.log`；此项不表示已经在真机运行 |
| `RelightTests` iOS 宿主测试 | `Relight` scheme，Debug，iPhone simulator | **7 项通过，0 失败；1.172 s；TEST SUCCEEDED** | 日志 `/private/tmp/relight-native-test.log`；结果包 `artifacts/NativeResults3.xcresult` |

SwiftPM 首次直接运行在 Codex 受限环境中因用户缓存写权限及嵌套 sandbox 失败，未进入测试。随后使用临时缓存和 SwiftPM 的 `--disable-sandbox` 完成编译及上述 41 项测试；外层工作区限制仍然有效。实际成功命令为：

```sh
CLANG_MODULE_CACHE_PATH=/private/tmp/relight-clang-cache \
SWIFTPM_MODULECACHE_OVERRIDE=/private/tmp/relight-swift-modulecache \
swift test --disable-sandbox --package-path modules/spatial-relight
```

SwiftPM 测试目标不包含 Expo Module、原生 View、ARSession 或完整 RelightRuntime 的 iOS 宿主执行。JS 测试的原生替身仅用于验证 ViewModel；它们不构成原生桥接已经运行的证明。

推理队列新增 3 项回归测试：校准版本更新、暂停后同 epoch 恢复、以及最新帧合并。帧携带入队时的不可变 token，出队时校验，不重新领取当前版本。临时恢复旧的出队重新标记行为时，前两项回归测试确实失败；修复版本的全部 41 项测试通过。生产路径不生成测试帧。

另行通过的 7 项 iOS 宿主测试实际初始化打包后的 Metal 资源、加载 DA3 并绑定预览；覆盖注册表替换/关闭幂等、宿主关闭期间迟到创建不会复活运行时、旧 View 不会解绑新 owner，以及不支持的模式/灯参数明确报错。模拟器 AR 启动被拒绝，未生成伪 tracking 或保存就绪状态。打包的 `SpatialRelightResources.bundle` 包含编译后的 `RelightShaders.metallib`、`DA3Small.mlmodelc`、manifest 与许可。

Mac Metal 检查由原生实现任务执行，日志保存于本次工作目录外的 `/private/tmp/relight-metal-validation.log`。执行命令为 `/private/tmp/validate-relight-renderer /private/tmp/RelightShaders.metallib`，日志包括：

- 四种方向的 model/sensor/display 坐标往返；竖屏补边与裁剪后有效区域排除。
- Swift/Metal uniform 布局一致，GPU BGRA 输入通道符合预期。
- 中央 ROI 的 GPU coverage 计数正确；禁用补光时 coverage 为零。
- 强度为零、深度过期时输出逐字节等于相机模式；正强度确实增加 RGB 光照。
- 世界表面 G-buffer pipeline 创建成功；竖屏 GPU 输入方向正确、完整垂直视野保留，补边使用 ImageNet 均值。

这些检查使用 Mac GPU 和构造输入，不启动 ARSession、不调用真实相机或证明 iPhone 的 ANE 分配/联合帧率。迁入的 `DA3Small.host-validation.json` 是来源基线的历史主机数值报告，本次未重新进行模型转换或数值报告生成。

## 模拟器运行记录

最终 `RelightUI` Release UI 测试 **1 项通过，0 失败、0 跳过**。在 iPhone 17 / iOS 26.2 上执行三次进入和返回编辑器，逐次等待实际原生预览布局与模型就绪，切换横竖屏及显示模式，断言控件、提示和卡片的水平边界，最后终止并重新启动 App。全程保持真实的 AR 不支持提示。

- [原生宿主测试摘要](evidence/native-summary.json)：7/7 通过。
- [Release UI 测试摘要](evidence/ui-summary.json)：1/1 通过。
- [模拟器编辑页截图](evidence/editor-portrait.png)：真实模型就绪与原生预览绑定；预览为空，因为没有启动 AR 相机。
- [Metal 数值验证日志](evidence/metal-validation.txt)。

完整 Xcode 结果包保留在 `artifacts/NativeResults3.xcresult` 与 `artifacts/UIResults5.xcresult`，构建产物和用户工作区数据不入 Git。GitHub Actions 按同一锁定环境执行契约、原生宿主与 Release UI 检查；最新状态以仓库 Actions 为准。

## 待真机验收

| 检查 | 当前记录 | 通过条件 |
| --- | --- | --- |
| 真机 AR 全链路 | **未执行** | 下方真机清单通过并记录设备、系统、构建配置与结果 |
| 真机性能与 ANE / 温控 | **未执行** | 真机 Instruments 与持续运行数据；不从宿主模型耗时推断 |

仓库维护 `ios/RelightTests` / `ios/RelightUITests` 测试源码及共享 `Relight` / `RelightUI` scheme。重新生成 iOS 工程后按 README 执行 `tools/configure_test_host.rb`，再执行 `pnpm pods`（即 `rbenv exec bundle exec ruby tools/install_pods.rb`）。安装器验证固定依赖图及标准化的 ExpoModulesCore Podspec，处理 checkout 路径导致的唯一校验值变化；不直接使用跨路径不兼容的 `pod install --deployment`。宿主测试入口为 `Relight` Debug `test`，UI 入口为 `RelightUI` Release `test`；实际运行时需选定已安装的 iPhone simulator，并保存 Xcode 结果包。

## 原生检查复现入口

在完成固定模型下载和 `pnpm pods` 后，从独立 checkout 根目录运行。先从设备列表选取可用的 iPhone simulator，将 UUID 填入 `RELIGHT_SIMULATOR_ID`：

```sh
xcrun simctl list devices available
RELIGHT_SIMULATOR_ID='<iPhone simulator UUID>'

xcodebuild -workspace ios/Relight.xcworkspace -scheme Relight \
  -configuration Release -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath artifacts/DerivedData CODE_SIGNING_ALLOWED=NO build

xcodebuild -workspace ios/Relight.xcworkspace -scheme Relight \
  -configuration Release -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -derivedDataPath artifacts/DeviceDerivedData CODE_SIGNING_ALLOWED=NO build

xcodebuild -workspace ios/Relight.xcworkspace -scheme Relight \
  -configuration Debug -destination "id=$RELIGHT_SIMULATOR_ID" \
  -derivedDataPath artifacts/TestDerivedData \
  -resultBundlePath artifacts/NativeResults-Repro.xcresult \
  CODE_SIGNING_ALLOWED=NO test

xcodebuild -workspace ios/Relight.xcworkspace -scheme RelightUI \
  -configuration Release -destination "id=$RELIGHT_SIMULATOR_ID" \
  -derivedDataPath artifacts/DerivedData \
  -resultBundlePath artifacts/UIResults-Repro.xcresult \
  CODE_SIGNING_ALLOWED=NO test
```

重复运行时，`-resultBundlePath` 需指向尚不存在的结果目录。强化版 UI 测试已通过，完整结果包位于本次 checkout 的 `artifacts/UIResults5.xcresult`。未签名设备构建验证编译、链接与资源打包；安装到 iPhone 并进行真实 AR 操作还需有效签名和下方真机验收。

## 后续真机清单

- [ ] 在支持 ARKit 的 iOS 26+ iPhone 上验证授权、扫描、校准与放灯；横竖屏 raycast 位置一致。
- [ ] 核对四种预览、灯高 0–3 m、强度 0–4 倍、任意 RGB，以及滑动最终值在保存中一致。
- [ ] 保存后退出，在原场景根据参考图恢复；等待重定位并重新校准，不能提前宣告现场对齐。
- [ ] 验证前后台与返回后资源清理；拒绝权限、追踪丢失、模型失败和异步原生错误可见。
- [ ] 记录真实联合负载、帧率、ANE 实际分配及持续温控，保留测量条件和证据。

## 第五批 Windows业务与运维交付

2026-11-05：统一check:handoff --ios-export通过类型、架构、服务器编译、19文件180项测试、12项数据库设计检查、编译服务/目录锁/维护CLI自检和744模块iOS JavaScript导出。运行日志与机器可读报告在artifacts/verification/2026-11-05T03-45-09-132Z-13908/。

维护恢复测试使用隔离SQLite和对象目录，验证WAL、项目/历史/回执恢复、文件损坏、无覆盖和未完成目录拒绝。API样例只在测试内注入Apple身份，生产没有测试登录。真实Apple、Mac原生、iPhone、空间算法/跨设备地图导入和外部部署仍待验证。详见[business/milestone-v.md](business/milestone-v.md)。
