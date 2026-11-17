# main 主 App 启动、模型准备与 iPhone 调试

适用源码为 2026-11-17 的 main，基线 fa21a57。文中的命令默认在 relight-app 仓库根目录执行。说明依据该提交的 package.json、模型脚本、Podspec、产品配置和实际构建流程核对。

## 相对 Yankai 原前端的变化

以 Yankai 的 2fb5cfc / 413176c 前端和后续 2457a57 接入版为历史参照。旧 README 同时保留了 Expo Go 界面演示和双目录联调的说明。

| 项目 | 旧流程 | 当前 main |
| --- | --- | --- |
| 代码目录 | 前端关联另一份业务后端 checkout | 一个 checkout，产品目录 LightStudioRN，业务和原生模块位于同仓库 |
| 后端关联 | link-relight.cjs、relight.config.json、按电脑配置 backendPath | Metro、TypeScript 和 Autolinking 固定关联本仓库，无需运行 link 脚本 |
| 根目录启动 | 原技术 Demo | pnpm start / pnpm ios 启动产品 |
| 原生工程 | 根据前端路径生成并关联外部模块 | 产品工程生成在 LightStudioRN/ios；根目录 ios 是 Relight 技术 Demo |
| 补光实现 | 早期 UI / 接入交付仍有原生待实现项 | 照片和实时布光均为 Apple V2 Small F16 + Metal，同一套原生补光 |
| 产品模型准备 | 在业务后端运行完整模型下载 | 运行产品 models:fetch，只取 V2 |
| 运行容器 | 旧文档曾用 Expo Go 演示界面 | 完整产品需要包含 SpatialRelight 的原生开发构建 |
| 编辑入口 | 旧选材页含视频 | 首页照片布光 / 实时布光，视频入口已移除 |

## 第一次配置 Mac

固定版本在仓库中维护：Node 26.11.1、pnpm 11.25.0、Ruby 3.4.11、Bundler 2.6.9、CocoaPods 1.17.0。使用支持本工程 iOS 26+ 的 Xcode 和已选择的 Command Line Tools。首次配置需下载 Metal 编译工具。

```sh
node --version
pnpm --version
rbenv version
xcodebuild -version
xcodebuild -downloadComponent MetalToolchain

pnpm install --frozen-lockfile
pnpm app:install
rbenv exec gem install bundler -v 2.6.9
rbenv exec bundle install
npm --prefix LightStudioRN run models:fetch
```

根目录使用 pnpm-lock.yaml，产品子目录通过 npm ci 使用自己的 package-lock.json。pnpm app:install 就是执行产品 npm ci。

## 主 App 模型下载

```sh
npm --prefix LightStudioRN run models:fetch
# 等价的根目录命令
python3 tools/fetch_model.py --model daV2Small
```

下载 Apple 官方 DepthAnythingV2SmallF16.mlpackage，输入输出 518×392，固定上游 apple/coreml-depth-anything-v2-small 的版本 cfef6f6f2a70783dedc0bfae40cecbc2052285d3。来源为公开 Hugging Face，脚本用 curl 下载 manifest 列出的文件，并逐文件验证 SHA256。模型原包保持 Apple 发布格式，无需安装 PyTorch、coremltools 或自行转换/量化。

落盘位置为：

```text
modules/spatial-relight/ios/Resources/Models/
  DepthAnythingV2SmallF16.mlpackage/
  DepthAnythingV2SmallF16.manifest.json
```

权重在 Git 忽略列表中，换电脑或干净检出后需要准备。文件正确时重复运行只校验。已有 V2 包不匹配时，脚本保留文件并报错，应先手动移开该包再重试。下载发生在开发电脑，随后由原生构建打进安装包；App 使用包内模型。

产品配置插件会给生成的 Podfile 加入 SPATIAL_RELIGHT_PRODUCT_MODELS=1，SpatialRelight Pod 因而只打包 V2。照片和实时产品会话固定使用 coremlMetal + daV2Small + matched，不需要注册 Demo 的 WebGPU 运行时。

如果要同时运行技术 Demo，再执行：

```sh
gh auth status
pnpm models:fetch
```

根目录命令会准备 V2、DA3，以及 DepthART Small / Base / Large 三个 448×448 balanced 权重。DA3 从本仓库 models-da3-small-v1 私有 GitHub Release 获取，需要有仓库访问权限的 gh 登录；DepthART 来自固定版本的公开 Hugging Face。DepthART 文件进入 assets/depthart/。脚本分别按 manifest 校验。产品联调可以只执行产品模型命令。

## 生成产品 iOS 工程与签名

LightStudioRN/ios 在 Git 中被忽略，首次检出需要生成。个人团队做本机测试时，在本终端先设置自己的唯一 Bundle ID，后续 prebuild、Metro 和 Expo 构建使用同一配置。

```sh
export LIGHTSTUDIO_LOCAL_BUNDLE_ID=com.yourname.lightstudio.local
pnpm prebuild

(cd LightStudioRN/ios && BUNDLE_GEMFILE=../../Gemfile rbenv exec bundle exec pod install)
```

LIGHTSTUDIO_LOCAL_BUNDLE_ID 会替换默认 com.zhangyankai.lightstudio.rn，并移除本机版的 Sign in with Apple entitlement，便于 Personal Team 签名。使用支持正式 Apple 登录的团队时可采用默认 Bundle ID 和对应授权配置。

在 Xcode 打开 LightStudioRN/ios/app.xcworkspace，选 app scheme 和自己的 iPhone，在 Signing & Capabilities 选择自己的开发团队。示例中的 Bundle ID 和 Team 应按开发者账号配置。

根目录 pnpm pods 使用根目录 Demo 的受控 Pods 安装脚本。产品 Pods 使用上面的 LightStudioRN/ios 命令。生成配置变更后再次运行产品 prebuild 和 pod install，并审阅生成结果。

## 日常开发与调试

终端一，保持与生成工程时相同的 LIGHTSTUDIO_LOCAL_BUNDLE_ID：

```sh
pnpm start
```

终端二，在根目录使用同一签名配置：

```sh
export LIGHTSTUDIO_LOCAL_BUNDLE_ID=com.yourname.lightstudio.local
pnpm ios -- --device
```

pnpm start 等价于 npm --prefix LightStudioRN run start -- --dev-client；pnpm ios 等价于产品 expo run:ios。也可以在上述产品 Xcode workspace 中按 Run。开发构建默认依赖 Metro，手机和电脑需要可达。看到 Searching for development servers 时，先确认启动了产品 Metro、网络可达，再选择对应开发服务器。

修改 React/TypeScript 页面通常通过 Metro 刷新。修改 Swift、Metal、原生依赖或包内模型，需要重新构建安装；修改原生生成配置后还需要重新 prebuild / 安装 Pods。

用 iPhone 测 AR 追踪、放灯和地图恢复。模拟器适合看布局、导航、错误状态和可支持的照片流程；AR 相机效果与空间恢复需在真机测试。

## 安装可脱离 Metro 的 Release

完成模型、生成工程、Pods 和签名配置后，从根目录构建：

```sh
xcodebuild \
  -workspace LightStudioRN/ios/app.xcworkspace \
  -scheme app -configuration Release \
  -destination 'generic/platform=iOS' \
  -derivedDataPath artifacts/ProductRelease \
  DEVELOPMENT_TEAM=YOUR_TEAM_ID CODE_SIGN_STYLE=Automatic \
  build
```

YOUR_TEAM_ID 替换为自己的团队 ID，签名工程的 Bundle ID 应与前面生成时一致。命令行签名需要本机 Xcode 账号、证书和设备描述文件已配置。

产物为 artifacts/ProductRelease/Build/Products/Release-iphoneos/app.app。Release 构建嵌入 JS bundle，可以脱离 Metro 启动。可用 Xcode 安装或执行：

```sh
xcrun devicectl list devices
xcrun devicectl device install app --device YOUR_DEVICE_ID \
  artifacts/ProductRelease/Build/Products/Release-iphoneos/app.app
xcrun devicectl device process launch --device YOUR_DEVICE_ID \
  com.yourname.lightstudio.local
```

手机需解锁并信任开发者。产物中的 App 身份取决于生成工程的 Bundle ID。pnpm app:export 只生成 JS/Hermes 导出，完整 iPhone 安装包还要经过原生构建和签名。

## 打开产品后的测试路径

选择「本机联调（无需登录，可保存项目）」进入。首页「照片布光」直接选照片，「实时布光」进入相机授权/取景，「开始布光」提供二选一。

实时追踪就绪后点击预览，在相机前方 1 米放灯，单指拖动、双指调远近。全屏、灯体显隐、环境亮度和三类灯均可现场调整。保存需要正常追踪，并且 ARKit 地图处于 extending 或 mapped；保存面板显示未就绪原因。重开本机 AR 项目需要返回原场景完成重定位。

照片使用 V2 深度和 Metal 补光，支持灯体/框线/隐藏、环境亮度、灯组和 JPG/PNG 导出。成片自动排除灯体与编辑标记。跨手机 AR 原生地图导入与跨场景模板恢复仍有待接入项。

## 云端配置与技术 Demo

本机编辑、保存和重开可以独立运行。云账号和同步配置参照 LightStudioRN/.env.example，在产品目录的 .env.local 中填写 EXPO_PUBLIC_API_URL 等字段。该文件不进入 Git，旧文档中的个人 .env.local 也不会随克隆取得。实际地址由团队当前部署确定。

技术 Demo 使用 pnpm demo:start / pnpm demo:ios / pnpm demo:prebuild。Xcode 工程为根目录 ios/Relight.xcworkspace，scheme 为 Relight。Demo 保留三管线、多个模型及旧版入口，用于算法对比。

## 提交前检查

```sh
pnpm typecheck
pnpm lint
pnpm app:check
npm --prefix LightStudioRN run test:entry
npm --prefix LightStudioRN run test:photo
```

pnpm check:integration 提供更完整的业务、云端与产品检查。以上检查配合原生构建和 iPhone 验收使用。

## 常见卡点

| 现象 | 核对项 |
| --- | --- |
| 启动出现技术 Demo | Xcode 是否打开根目录 Relight workspace；主 App 应打开 LightStudioRN 的 app workspace |
| Searching for development servers | 安装的是开发版时启动产品 pnpm start，确认网络可达；离线体验使用签名 Release |
| 找不到 SpatialRelight | 确认使用自定义原生构建，执行产品 prebuild / Pods 并重建 |
| 产品构建缺少 DA3 | 检查产品 Podfile 中 SPATIAL_RELIGHT_PRODUCT_MODELS=1 是否已由插件生成，重新安装产品 Pods |
| V2 模型缺失 | 运行产品 models:fetch，成功后重新构建；app:check 只检查模型目录存在，完整哈希校验由下载脚本执行 |
| Personal Team 提示不支持 Apple 登录 | 使用自己的 LIGHTSTUDIO_LOCAL_BUNDLE_ID 重新生成工程，检查产品签名配置 |
| 实时保存按钮灰色 | 查看保存面板提示，确认正常追踪、地图可用和重定位完成；补光已经显示不代表地图已准备好 |
| 调 Swift/Metal 刷新没生效 | 重新原生构建并安装，核对正在运行的 App / Bundle ID |
