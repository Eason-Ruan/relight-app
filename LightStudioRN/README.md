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
# 复制 LightStudioRN/.env.example 为 LightStudioRN/.env.local
pnpm start
# 另一终端，从同一个仓库根目录构建产品应用：
pnpm ios
```

## 首次运行注意事项

- **后端地址**：不配置 `EXPO_PUBLIC_API_URL` 时会默认连线上服务 `https://8.138.39.187`，可以直接注册/登录；想连本地服务再在 `.env.local` 里覆盖。
- **本机数据库版本不兼容**：如果这台设备之前装过更新版本的应用，启动会提示
  *“本机数据版本不兼容 / Database was created by a newer application (schema 7 > 5)”*。
  这是本机 SQLite 的 `user_version` 比当前代码新。按提示点「重置本机数据」即可继续
  （只清本机项目与收藏，云端数据不受影响，重新登录会自动下载）。
- **必须是 development build**：Expo Go 跑不了原生布光模块。

联网操作沿用本机代理环境，例如 `HTTP_PROXY` / `HTTPS_PROXY`。
原生模块需要 development build，Expo Go 不能运行完整应用。
`pnpm ios` 使用本目录生成的 iOS 工程；仓库根目录的 `ios/Relight.xcworkspace` 是旧技术演示与宿主测试入口。
Mac 首次构建需 Xcode、MetalToolchain 与 CocoaPods。先用 `pnpm prebuild` 生成本目录工程，
再在 `LightStudioRN/ios` 执行：

```sh
BUNDLE_GEMFILE=../../Gemfile rbenv exec bundle exec pod install
```

## 当前能力

- 首页、项目列表、照片工作台、实时布光、灯光组、圆柱主体模板及照片成片导出。账号支持邮箱验证码注册及密码或验证码登录。
- 项目、历史版本、素材、灯光组和收藏通过同仓库的业务服务持久化。
- 照片工作台和 AR 编辑器使用 Apple DA V2 Small F16 和 Metal。最多同时启用八盏点光、矩形面光或聚光灯。预览可切换原图、显示灯体、调节环境亮度。环境亮度随项目版本保存。
- 照片从底部「＋」加灯，右侧逐盏选择、调节和开关。编辑预览可显示灯体、仅显示框线或隐藏灯位。
- 「下一步」可将已保存的照片版本导出为 JPG 或 PNG，选择原尺寸或长边最多 2048 像素。照片导出后加入系统相册；灯光信息可单独导出 JSON。
- 实时相机底部可切换拍照与录像。拍摄使用最终 Metal 补光画面，照片为 JPG、视频为 MP4，停止拍摄后保存到系统相册；当前视频不含麦克风声音。实际相机、地图、重定位和真机录制流畅度需要 iPhone 验收。
- 项目和方案保存在本机；登录后可选择上传尚未上传的项目。云端项目在登录及联网后自动下载。账号资料、头像、密码及注销操作连接后端接口。

### 在本机测试产品 Release

个人开发团队可在生成 iOS 工程及构建时设置 `LIGHTSTUDIO_LOCAL_BUNDLE_ID`，使用独立的 Bundle ID 签名。应用需要先用邮箱账号登录。iOS 最低部署版本为 18.0；实时相机和照片布光仍需在目标 iPhone 上验收。

首页「照片布光」直接选图，「实时布光」进入相机流程，「开始布光」提供二选一。AR 在追踪就绪后点击预览放灯。原位恢复需返回保存时的环境。照片可以在零灯时调整环境亮度，再逐盏添加光源。

登录、个人资料和云端项目需要运行中的后端 API。将 `.env.example` 复制为 `.env.local`；示例已指向当前团队服务器，服务器迁移后更新此值：

```dotenv
EXPO_PUBLIC_API_URL=https://8.138.39.187
```

邮箱验证码、密码登录、云端数据和个人资料都依赖该 API 以及后端的邮件发送配置。`pnpm app:install` 使用本目录的 `package-lock.json`；安装或签名配置变更后需重建开发版。模型权重不提交到 Git，`models:fetch` 会下载并校验产品 iOS 构建需要的公开 DA V2 Small 模型。首次在真机运行仍需在 Xcode 选择自己的签名团队，照片布光与实时相机须在 iPhone 上验收。

## 检查

从仓库根目录运行：

```sh
pnpm check:integration
pnpm app:export
```

前者包括业务层交付检查、前端路径/类型/lint 和云端下载测试，后者只验证 iOS JS/Hermes 打包。
它们不能替代 Pods、Swift、模拟器或 iPhone 验收。

当前整合说明见 [单仓库整合](../docs/handoff/2026-11-14-unified-app.md)。
[11 月 12 日交付记录](docs/后端接入开发与测试_2026-11-12.md)保留当时的双 checkout 操作和验证证据，仅作历史参考。
