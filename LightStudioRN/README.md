# 打光助手 · 产品前端

本目录是 relight-app 同一仓库内的 Expo SDK 58 / React Native 产品应用。
页面和导航位于 `src/app`，状态与界面组件位于 `src/studio`。
业务服务使用仓库根目录 `src/integration/{mobile,cloud}.ts`，原生模块使用 `../modules/spatial-relight`。
只需一个 checkout，无需克隆第二个分支、编辑外部路径或运行 link:relight。

首次联调、模型下载、个人签名和 Release 构建见[main 主 App 开发说明](../docs/handoff/main-app-development.md)。

## 安装和运行

在仓库根目录使用 `.node-version` 指定的 Node 和 package.json 指定的 pnpm：

```sh
pnpm install --frozen-lockfile
pnpm app:install
npm --prefix LightStudioRN run models:fetch
pnpm start
# 另一终端，从同一个仓库根目录构建产品应用：
pnpm ios
```

联网操作沿用本机代理环境，例如 `HTTP_PROXY` / `HTTPS_PROXY`。
原生模块需要 development build，Expo Go 不能运行完整应用。
`pnpm ios` 使用本目录生成的 iOS 工程；仓库根目录的 `ios/Relight.xcworkspace` 是旧技术演示与宿主测试入口。
Mac 首次构建需 Xcode、MetalToolchain 与 CocoaPods。先用 `pnpm prebuild` 生成本目录工程，
再在 `LightStudioRN/ios` 执行：

```sh
BUNDLE_GEMFILE=../../Gemfile rbenv exec bundle exec pod install
```

## 当前能力

- 首页、项目列表、照片工作台、实时布光、灯光组、模板展示及照片成片导出流程。
- 项目、历史版本、素材、灯光组和收藏通过同仓库的业务服务持久化。
- 照片工作台和 AR 编辑器使用 Apple DA V2 Small F16 和 Metal。最多同时启用八盏点光、矩形面光或聚光灯。预览可切换原图、显示灯体、调节环境亮度。环境亮度随项目版本保存。
- 照片从底部「＋」加灯，右侧逐盏选择、调节和开关。编辑预览可显示灯体、仅显示框线或隐藏灯位。
- 「下一步」可将已保存的照片版本导出为 JPG 或 PNG，选择原尺寸或长边最多 2048 像素。成片保留补光与环境亮度，自动关闭灯位标记。灯光信息可单独导出 JSON。
- AR 编辑器复用原生 SpatialRelight；实际相机、地图和重定位需要 iPhone 验收。

- Apple/同步/备份/社区入口已接服务；真实登录和多设备验收按部署开关及验证记录执行。

### 在本机测试产品 Release

个人开发团队可在生成 iOS 工程及构建时设置 `LIGHTSTUDIO_LOCAL_BUNDLE_ID`，使用独立的 Bundle ID 签名。此构建可从「本机联调（无需登录，可保存项目）」进入。正式产品签名沿用默认 Bundle ID 和 Apple 登录能力。

首页「照片布光」直接选图，「实时布光」进入相机流程，「开始布光」提供二选一。AR 在追踪就绪后点击预览放灯。原位恢复需返回保存时的环境。照片可以在零灯时调整环境亮度，再逐盏添加光源。

本机开发不要求运行云端 API。可选云端地址在 `.env.local` 配置：

```dotenv
EXPO_PUBLIC_API_URL=https://8.138.39.187
```

不把邮箱体验登录或 Google 资料授权当作已验证的应用账号。
Google iOS Client ID 可参照 `.env.example` 配置；原生依赖或签名配置变更后需重建开发版。

## 检查

从仓库根目录运行：

```sh
pnpm check:integration
pnpm app:export
```

前者包括业务层交付检查、前端路径/类型/lint 和隔离 Apple 协议测试，后者只验证 iOS JS/Hermes 打包。
它们不能替代 Pods、Swift、模拟器或 iPhone 验收。

当前整合说明见 [单仓库整合](../docs/handoff/2026-11-14-unified-app.md)。
[11 月 12 日交付记录](docs/后端接入开发与测试_2026-11-12.md)保留当时的双 checkout 操作和验证证据，仅作历史参考。
