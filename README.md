# Relight

面向 iPhone、iOS 26+ 的 Expo / React Native 空间补光应用。React Native 负责界面与 MVVM 状态；本地 Expo 模块 `SpatialRelight` 负责 ARKit、DA3-Small Core ML 推理和 Metal 实时渲染。

需求基线为飞书[《系统架构设计与开发节奏》](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)的 **435 版**。原生能力迁移自 [Eason-Ruan/TypeGPU-relighting · e8ccdaa7](https://github.com/Eason-Ruan/TypeGPU-relighting/tree/e8ccdaa7)。本仓库独立安装、构建，不需要原仓库或其本地路径。

## 当前可用范围

- 真机 AR 相机预览，竖屏 3:4、横屏 4:3；点击校准平面，再放置或移动一盏点光源。
- DA3-Small 336×252 相对深度，经 AR 平面校准后重建世界空间表面；相机、补光、深度、法线四种预览。
- 灯高 0–3 m、强度 0–4 倍、任意六位 RGB 颜色及颜色预设。界面 sRGB 输入转换为线性 sRGB 后提交原生层。
- 新建演示场景、保存本机 AR 地图/灯光/参考图、恢复最近存档；恢复需要在原场景重定位并重新校准。
- 追踪、模型、几何、异步错误和不支持 AR 的设备状态展示；前后台暂停/恢复与退出资源清理。

当前入口中的 `ProjectListView` 是资料库展示壳。Project、Preset、Auth、Community、光源转译（LightTranslation）、Assets、Sync 仅提供 DTO、接口和依赖边界，尚未连接业务服务。`projectId: 'demo'` 只标识技术演示，保存操作写入原生本机演示存档。

图像编辑、多灯、色温、任意方向、模板/光源坐标转译、业务项目增删改、账号登录、社区、云同步、导出与诊断面板均不在当前实现范围。原生层会对尚不支持的模式和灯光参数返回明确错误。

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
| 模型下载 | Python 3 标准库、GitHub CLI；账号须能访问本仓库的私有 Release |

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
rbenv exec bundle exec pod install --project-directory=ios
```

模型发布固定为本仓库 `Eason-Ruan/relight-app` 的 `models-da3-small-v1` / `DA3Small-336x252.mlpackage.zip`。`tools/model-release.json` 固定 ZIP 哈希，模型 manifest 固定包内全部文件哈希；模型权重不进入 Git。已有正确模型时下载脚本仅校验，已有不匹配模型时保留文件并报错。完整流程见[模型说明](modules/spatial-relight/ios/Resources/Models/MODEL.md)。

## 运行与构建

需要原生开发构建；Expo Go 没有 `SpatialRelight` 模块。

```sh
pnpm start
```

另一个终端运行 `pnpm ios` 构建并打开 iOS 应用，或在 Xcode 打开 `ios/Relight.xcworkspace`，选择 `Relight` scheme 与目标设备。真机构建还需要配置 Apple 开发签名。

仓库已包含 iOS 工程。修改 `app.config.ts` 或原生插件配置后，可执行 `pnpm prebuild` 重新生成，再重新安装 Pods；审阅生成的原生差异。应用只面向 iPhone，支持竖屏及左右横屏，最低 iOS 26.0。

## 验证与验收

下列命令是验证入口；构建命令、检查清单和源码中的历史模型报告分别描述不同验证范围，不能互相替代。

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

真机验收应在 iOS 26+、支持 ARKit 的 iPhone 上完成：允许相机权限，缓慢扫描，校准并放灯；核对横竖屏点击位置、四种预览、灯高/强度/任意颜色与最终滑动值；确认保存、退出后恢复、参考图、重定位与重新校准，以及前后台和返回后的资源清理。拒绝相机权限、暂时失去追踪、模型不可用时应展示真实错误。性能、实际 ANE 分配和持续温控需要真机测量。

实现边界与桥接契约见[架构说明](docs/architecture.md)；迁移依据、源文件映射与后续接入约束见[迁移说明](docs/migration.md)。
