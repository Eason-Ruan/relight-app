# 打光助手 · 产品前端

本目录是 relight-app 同一仓库内的 Expo SDK 58 / React Native 产品应用。
页面和导航位于 `src/app`，状态与界面组件位于 `src/studio`。
业务服务使用仓库根目录 `src/integration/{mobile,cloud}.ts`，原生模块使用 `../modules/spatial-relight`。
只需一个 checkout，无需克隆第二个分支、编辑外部路径或运行 link:relight。

## 安装和运行

在仓库根目录使用 `.node-version` 指定的 Node 和 package.json 指定的 pnpm：

```sh
pnpm install --frozen-lockfile
pnpm app:install
pnpm models:fetch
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

- 首页、项目列表、照片工作台、灯光组、模板展示、视频原片预览及导出流程。
- 项目、历史版本、素材、灯光组和收藏通过同仓库的业务服务持久化。
- 照片工作台和 AR 编辑器均通过 SpatialRelight 渲染点光、矩形面光和聚光灯。最多同时启用八盏，可逐灯调整位置、方向、色温或 RGB 并保存。
- 灯光信息可导出 JSON；图片和视频成片导出仍缺真实渲染接口。
- AR 编辑器复用原生 SpatialRelight；实际相机、地图和重定位需要 iPhone 验收。
- Apple/同步/备份/社区入口已接服务；真实登录和多设备验收按部署开关及验证记录执行。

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
