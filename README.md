# Relight · 单仓库产品应用

当前分支将前端接入版 `2457a57` 与后端交付版 `e080805` 合并，只有一份源码 checkout。
`LightStudioRN/` 是产品 UI，根目录 `src/` 是业务服务与原 AR 编辑器，`modules/spatial-relight/` 是原生算法，
`server/` 是可选独立部署的云端 API。无需再通过另一份仓库目录关联源码。

## 开始开发

```sh
pnpm install --frozen-lockfile
pnpm app:install
npm --prefix LightStudioRN run models:fetch
pnpm start
# 另一终端：
pnpm ios
```

需要固定 Node/pnpm、Xcode、MetalToolchain 和 CocoaPods；联网安装使用本机代理。
产品照片与实时布光统一使用 Apple DA V2 Small F16 + Metal。上面的产品模型命令只下载 V2。需要技术 Demo 的多模型对比时，运行 `pnpm models:fetch`，准备 V2、DA3 和 DepthART Small / Base / Large。

主 App 的首次配置、签名、Metro 调试、Release 安装和旧前端差异见[main 开发说明](docs/handoff/main-app-development.md)。
产品 App 首次原生生成、Pods 和配置见 [产品 README](LightStudioRN/README.md)。

```sh
pnpm check:integration  # 业务层、服务端及产品前端的类型/lint/协议检查
pnpm app:export         # 产品 iOS JS/Hermes 导出，不是原生构建
```

产品界面使用 `pnpm start` / `pnpm ios` / `pnpm prebuild`。
原技术演示使用 `pnpm demo:start` / `pnpm demo:ios` / `pnpm demo:prebuild`，
根目录 `ios/Relight.xcworkspace` 的宿主测试保持独立。
业务层 `pnpm check:handoff`、Swift 核心 `pnpm test:swift` 和云端 server:* 命令保留。

整合边界及验证结果见 [整合说明](docs/handoff/2026-11-14-unified-app.md)。

---

以下保留原业务/原生技术演示文档；其中旧 `start` / `ios` / `prebuild` 命令请使用上面的 `demo:*` 名称。

# Relight

## 当前后端交付（2026-11-10）

开发分支 `codex/backend-development` 提交手机端数据服务、云端 API、部署配置与文档，不包含 `LightStudioRN` 前端目录。
先看 [本次后端提交说明](docs/handoff/2026-11-10-backend-submission.md)：已完成内容、191 项测试、ECS 状态和 Apple/原生/前端待验收项。
手机 SQLite v4，云 SQLite v2；云端已部署，真实 Apple 登录暂未启用。下文分批说明保留开发过程，最新状态以本次提交及交接说明为准。


面向 iPhone、iOS 26+ 的 Expo / React Native 空间补光应用。React Native 负责界面与 MVVM 状态；本地 Expo 模块 `SpatialRelight` 负责 ARKit、Apple DA V2 Small / DA3-Small 的 Core ML 推理和 Metal 实时渲染。

需求基线为飞书[《系统架构设计与开发节奏》](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)的 **435 版**。原生能力迁移自 [Eason-Ruan/TypeGPU-relighting · e8ccdaa7](https://github.com/Eason-Ruan/TypeGPU-relighting/tree/e8ccdaa7)。本仓库独立安装、构建，不需要原仓库或其本地路径。

## 当前可用范围

- 真机 AR 相机预览，竖屏 3:4、横屏 4:3；直接点击目标即可默认放置点光源；在底部「灯光」中也可选择矩形面光源或聚光灯后放置。每个场景最多同时启用 8 盏。
- 新场景默认 Apple DA V2 Small（518×392），可在同一场景切换 DA3-Small（336×252）。用选中的 AR 平面重建米制表面，在相机、补光、深度或法线视图中对比。
- 选中灯可调灯高、强度、RGB 或色温。面光源可调宽高、朝向、旋转和柔和度；聚光灯可调光束角、朝向和边缘柔和度。
- 从图片创建项目会进入原生照片预览。灯位采用正向原图 UV，面光宽高以原图短边为单位。
- 新建演示场景、保存本机 AR 地图/灯光/参考图、恢复最近存档；恢复需要在原场景重定位，深度自动准备。
- 追踪、模型、几何、异步错误和不支持 AR 的设备状态展示；前后台暂停/恢复与退出资源清理。

当前已接入本机 SQLite 项目、历史版本、素材与地图索引；首页支持新建、改名、删除、历史打开和图片持久导入。正式项目保存由原生捕获后交给数据库事务。独立 AR 演示仍写原生演示存档。个人模板真实存储、转换接口接入、账号/社区和云同步业务已接入；真实空间转换实现、Apple真机登录与跨设备原生地图导入仍待相应联调。

技术 Demo 的「对比」页显示原生帧率、GPU 耗时、推理耗时和有效覆盖率。照片和 AR 使用同一组 Metal 灯光函数；八灯联合负载的帧率以真机测量为准。

## 开发环境

| 工具 | 固定版本 / 要求 |
| --- | --- |
| Node.js | 26.11.1，见 `.node-version` |
| pnpm | 11.25.0，见 `package.json#packageManager` |
| Expo / React Native / React | 58.0.22 / 0.88.1 / 19.3.0 |
| Ruby | 3.4.11，通过 rbenv，见 `.ruby-version` |
| Bundler | 2.6.9，见 `Gemfile.lock` |
| CocoaPods / xcodeproj | 1.17.0 / 1.28.1，由 Bundler 管理 |
| Apple 工具链 | macOS、支持 iOS 26 SDK 的 Xcode、已选择的 Xcode Command Line Tools、MetalToolchain |
| 模型下载 | Python 3、curl、GitHub CLI；账号须能访问本仓库的私有 Release |

首次配置 Xcode 时安装 Metal 编译组件；Pods 中的原生模块会编译 `.metal` 着色器：

```sh
xcodebuild -downloadComponent MetalToolchain
```

从仓库根目录安装依赖与固定模型，然后安装 Pods：

```sh
pnpm install --frozen-lockfile
gh auth status
pnpm models:fetch
rbenv exec gem install bundler -v 2.6.9
rbenv exec bundle install
pnpm pods
```

`pnpm pods` 等价于 `rbenv exec bundle exec ruby tools/install_pods.rb`。`ios/Podfile` 默认从 Google 提供的 Maven Central 镜像获取固定版本的 React Native / Hermes 预编译包；内容与上游发布哈希一致。镜像 URL 参与 Podspec 校验值，因此 `Podfile.lock` 与默认镜像一同固定，CI 与本地均使用 `tools/install_pods.rb` 校验固定依赖。更换 `ENTERPRISE_REPOSITORY` 时需重新安装并审阅锁文件；日常安装无需设置环境变量。该分支的锁文件已包含存储与身份 Pods。

Expo 58 的 `ExpoModulesCore` 预编译 Podspec 在两处嵌入当前仓库绝对路径，因此换目录后其普通 Podspec 校验值会变化。安装脚本仅允许这一项校验值随路径更新，并以去除当前根路径后的完整 JSON SHA256 核验该 Podspec；其余依赖图、版本、源和校验值必须与锁文件一致。脚本同时检查生成的锁文件和 `Pods/Manifest.lock` 一致，不恢复旧校验值来掩盖已安装状态。

Apple DA V2 Small 来自 Apple 在 Hugging Face 发布的 FP16 Core ML 包。DA3 的模型发布固定为本仓库 `Eason-Ruan/relight-app` 的 `models-da3-small-v1` / `DA3Small-336x252.mlpackage.zip`。`tools/model-release.json` 固定 ZIP 哈希，模型 manifest 固定包内全部文件哈希；模型权重不进入 Git。已有正确模型时下载脚本仅校验，已有不匹配模型时保留文件并报错。完整流程见[模型说明](modules/spatial-relight/ios/Resources/Models/MODEL.md)。

## 运行与构建

需要原生开发构建；Expo Go 没有 `SpatialRelight` 模块。

```sh
pnpm start
```

另一个终端运行 `pnpm ios` 构建并打开 iOS 应用，或在 Xcode 打开 `ios/Relight.xcworkspace`，选择 `Relight` scheme 与目标设备。真机构建还需要配置 Apple 开发签名。

在手机上比较补光时，打开根目录 `ios/Relight.xcworkspace`，用 `Relight` scheme 选择已连接的 iPhone 运行技术 Demo。进入「打开演示」，斜拍桌面或地面，使同一校准区域内的点有远近变化。直接点击目标放置一盏灯，在补光视图中切换 DA V2 → DA3 → DA V2；待新来源自动准备深度后比较同一物体的边缘。设备默认/传感器路径与自动选面规则见[自动 AR 深度说明](docs/automatic-ar-depth.md)。模型选择只对这次会话生效。

根目录技术 Demo 默认使用本机模式，可在 `Signing & Capabilities` 选择自己的 Personal Team 签名。要在该 Demo 联调云端 Apple 登录，先设置 `EXPO_PUBLIC_API_URL`，再按下方流程重新生成技术 Demo 的 iOS 工程，并选择支持 Sign in with Apple 的开发团队。产品 `LightStudioRN` 单独配置 Apple 登录。

仓库已包含 iOS 工程及受版本管理的原生测试宿主。修改 `app.config.ts` 或原生插件配置并重新生成时，需恢复测试 target/scheme，再安装 Pods；审阅生成的原生差异：

```sh
pnpm prebuild
rbenv exec bundle exec ruby tools/configure_test_host.rb
pnpm pods
```

`configure_test_host.rb` 幂等配置 `RelightTests` 宿主测试和 `RelightUITests` UI 测试，分别由共享 scheme `Relight` / `RelightUI` 运行。测试源码随 `ios/` 一同维护。应用只面向 iPhone，支持竖屏及左右横屏，最低 iOS 26.0。

## 验证与验收

下列命令是验证入口；已执行的结果和待完成项见[验证记录](docs/verification.md)。构建命令、检查清单和源码中的历史模型报告分别描述不同验证范围，不能互相替代。

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:swift
python3 -m unittest discover -s tools -p 'test_*.py'
pnpm exec expo export --platform ios --output-dir artifacts/js-export
xcodebuild -workspace ios/Relight.xcworkspace -scheme Relight \
  -configuration Debug -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath artifacts/DerivedData build CODE_SIGNING_ALLOWED=NO
```

模拟器验收包括编译、原生模块与 View 实际绑定、资源/模型状态、入口/编辑器界面、方向适配和“不支持 AR”的实际提示。编辑器保留 `created` session 并挂载原生 View，但不会启动 AR。模拟器不提供此应用所需的真实 AR 相机追踪，不能验收补光或地图恢复。

真机验收应在 iOS 26+、支持 ARKit 的 iPhone 上完成：允许相机权限，缓慢扫描并直接点击放灯；核对横竖屏点击位置、四种预览、灯高/强度/任意颜色与最终滑动值；确认保存、退出后恢复、参考图、重定位与自动深度恢复，以及前后台和返回后的资源清理。拒绝相机权限、暂时失去追踪、模型不可用时应展示真实错误。性能、实际 ANE 分配和持续温控需要真机测量。

实现边界与桥接契约见[架构说明](docs/architecture.md)；迁移依据、源文件映射与后续接入约束见[迁移说明](docs/migration.md)。


## 业务数据服务第一批（开发分支）

新增业务契约、工作区/错误/校验、历史查询与恢复准备接口，以及独立内存调用样例。
运行 pnpm example:business 查看正常保存、旧 head 冲突、模板缺参考和合成原生快照交接；
pnpm test:business-schema 验证数据库设计草案。无须下载模型或启动 iOS。

样例没有注册到 App，也没有读写真实素材、连接 SQLite、运行空间转换或访问云端。
完整接口与接入边界见[第一批交接说明](docs/business/milestone-i.md)，数据库设计见[本地数据库方案](docs/database/README.md)。

## 第二批：真实本机持久化

已接入 SQLite 迁移、项目列表与历史、素材持久文件、地图引用、事务保存、冲突检查、删除通知和本地 outbox。
运行 pnpm example:local 验证真实磁盘保存与关闭重开。完整实现与限制见[第二批交接说明](docs/business/milestone-ii.md)。
新增 Expo 原生依赖后，Mac 第一次请使用 pnpm pods:storage，再构建 iOS 开发版本；旧开发构建仅刷新 JS 不够。
图片目前支持持久导入和查看；真正图片补光仍受原生能力限制。

## 第三批：个人模板库与转换接入

已实现真实 SQLite 个人模板库、导入/历史/追加不可变版本、改名/软删除，以及编辑器应用、原生确认和项目来源记录。
运行 pnpm example:presets 验证真实磁盘流程；空间转换与原生捕获使用明确标注的测试替身。
转换负责人尚未提供 extract / resolve，App 默认没有转换器。缺参考会提示补齐，有参考但无实现会明确报未接入。
负责人可在本机服务初始化前注入真实实现。参考采集和真实 iPhone 跨现场验收仍待联调。
契约、接入示例和边界见[第三批交接说明](docs/business/milestone-iii.md)；[模板 JSON 样例](docs/business/examples/preset-v1.json)可用于个人库导入。

## 第四批：账号、同步与社区模板

已实现本机可运行的 Node HTTP API、服务端 SQLite 与持久文件、Apple 登录验签/安全凭据接入、独立账号工作区、冻结 outbox、文件先上传、幂等重试、逐操作回执、版本冲突合并，以及社区模板检索/导入/发布。

课程 Windows 电脑双击 Development/Start-Cloud-Server.cmd 即可编译启动；数据写入 Development/data/cloud-server。从仓库终端可运行 pnpm server:build、pnpm server:smoke 和 pnpm test:cloud。
没有配置 EXPO_PUBLIC_API_URL 时，App 保留本机模式。当前没有真实云部署或 Apple 开发者配置，登录与跨设备 AR 恢复待联调。

Mac 需 pnpm pods:cloud 并构建新的开发版本，再验收 Apple / SecureStore。详细见[第四批交接](docs/business/milestone-iv.md)、[服务器运行说明](server/README.md)与[HTTP API](docs/api/cloud-v1.md)。

## 第五批：交接、运维与统一验证

运行pnpm check:handoff统一检查类型、架构、服务器编译、全部JS/TS测试、数据库设计与真实进程自检；可加--ios-export。结果写入artifacts/verification/<运行编号>/，未通过步骤不会被记作成功。

pnpm example:api回放文档请求样例；pnpm test:maintenance验证备份恢复。编译后pnpm server:maintenance --help显示离线数据操作。维护工具要求停写、使用独占锁、校验数据库和完成对象，恢复只允许全新目录。

见[第五批交接](docs/business/milestone-v.md)、[接入入口](docs/handoff/README.md)、[验收矩阵](docs/handoff/acceptance.md)、[运维资料](docs/ops/database-maintenance.md)。Windows验证不能替代真实Apple、Mac原生、iPhone或生产部署验收。

## 本机前端接入（2026-11-07，更正目录安排）

前端保留在独立的 LightStudioRN，未合并到本仓库。本仓库保留自己的 App.tsx、index.ts、依赖及原生算法。此前临时复制进来的前端目录已撤回。

新增手机端导出入口 src/integration/mobile.ts 与 ProjectBridge.ts。前端通过本地路径引用这些服务，并通过 Expo Autolinking 引入 modules/spatial-relight；不通过 HTTP 调用“手机端后端”。

本阶段不启动 server，不配置 ECS，不修改云端代码，不打包。Mac 从 LightStudioRN 运行 Xcode App，详细命令见其 README 的“当前任务：两个目录、本机联调”一节。算法保持原样，原模型下载步骤仍适用。
