# 打光助手 · React Native iOS 前端

## 本地接入版本 · 2026-11-12
完整交接和 Mac 获取步骤见 [后端接入开发与测试](docs/后端接入开发与测试_2026-11-12.md)。


本目录从 GitHub `frontend-rn@413176cc` 克隆，接入工作参考原本机前端的 11 月 10 日版本。
交付分支为 `codex/frontend-integration-20261112`。
业务后端通过 `../../relight-app` 引用，对应 `codex/backend-development@e080805`。

已接入统一账号、图片参数保存、图片项目复制、个人灯光组、SQLite 收藏与旧数据迁移、云备份页面。

### Windows 目录及检查

```text
Development/code/
├── relight-app/                          业务后端
└── LightStudioRN-integration-20261112/    GitHub 克隆
    └── LightStudioRN/                   本次前端工作目录
```

先运行课程 `Development/tools/Enter-RelightApp.ps1` 设置 Node、E 盘缓存和临时目录，然后切换到上述前端工作目录。

```bash
npm ci --prefer-offline --no-audit --no-fund
node scripts/link-relight.cjs ../../relight-app
npm run check:local
npx tsc --noEmit
npm run lint
npm run test:apple
npx expo export --platform ios --max-workers 1
```

`test:apple` 运行前在业务后端执行 `pnpm server:build`。
关联脚本的路径参数相对于当前前端目录，换电脑后按实际目录重新运行。

### Mac 与 iPhone

将本次 `LightStudioRN/` 与业务 `relight-app/` 放在同一开发目录，先在后端安装固定依赖并运行 `pnpm models:fetch`。
前端执行 `npm ci`、`node scripts/link-relight.cjs ../relight-app` 和 `npm run check:local`，
随后运行 `npx expo prebuild --platform ios --no-install`，安装前端生成工程的 Pods，在 Xcode 打开前端 workspace。
使用包含 SpatialRelight、SQLite 和身份原生模块的 development build。
Metro 启动命令为 `npx expo start --dev-client --max-workers 1`。

本目录 `.env.local` 已填写 `EXPO_PUBLIC_API_URL=https://8.138.39.187`，换电脑后创建同名文件并填写该公开地址。
Apple 启用状态从 `/v1/config` 读取，真实登录仍需 Apple 开发者及签名配置。
先从“本机联调”入口验证图片导入、参数保存、退出重开、灯光组、收藏及项目复制。

Mac 编译、真实 Apple 授权、真机 AR 和重定位仍需联合验收。
真实图片/视频重打光及成片导出依赖原生引擎。

服务字段及部署资料见 [后端交付说明](https://github.com/Eason-Ruan/relight-app/blob/codex/backend-development/docs/handoff/2026-11-10-backend-submission.md)。
### 本次检查结果（2026-11-12）

| 检查 | 结果 |
| --- | --- |
| 后端路径、TypeScript/Metro 别名 | 通过 |
| TypeScript 与 Lint | 通过 |
| Apple 登录协议测试 | 10 项通过，临时身份及临时数据库 |
| iOS JavaScript/Hermes 导出 | 通过，1775 个模块 |
| 原生自动关联解析 | 找到业务后端 SpatialRelight，以及 SQLite、SecureStore、AppleAuthentication、FileSystem |

上述检查运行于 Windows。Mac Pods/Xcode 构建、iPhone AR 及真实 Apple 授权继续按联合验收流程验证。

以下保留上游前端的阶段说明。


这是按小组飞书架构文档改写的 **Expo SDK 58 / React Native / TypeScript** 前端工程。`LightStudioIOS/` 中的 SwiftUI 工程保留作视觉参考，当前继续开发请使用本目录。

本目录是组仓库 [Eason-Ruan/relight-app](https://github.com/Eason-Ruan/relight-app) 的 `LightStudioRN/` 子目录，后端与原生模块在同库的仓库根目录。前端通过 `relight.config.json` 的 `backendPath`（默认 `../relight-app`）引用后端工程，所以单独克隆本库只能看到界面、无法联调；本地开发时需要把后端工程放在与本目录同级的位置。

## 本地运行

```bash
cd LightStudioRN
npm install
npx expo start --ios
```

第一次在 iPhone 模拟器运行时，Expo CLI 会安装 Expo Go。也可以先执行 `npx expo start`，再按 `i` 打开模拟器。当前前端页面可在 Expo Go 中演示；接入小组的 `SpatialRelightModule` 原生代码后，需要创建 **development build**，不能继续用通用 Expo Go 测试该模块。

## 已迁移的页面

- 首页、项目列表（搜索／继续编辑／重命名／复制／删除）。
- 模板库（分类／搜索／收藏／我的方案）和模板详情。
- 布光工作台（亮度／色温／光源数／模板套用／A-B 对比）、灯位参考。
- 导出设置、结果页、个人页。
- 重新设计的登录／注册页：深绿与暖金视觉、表单校验、密码显隐、Google 登录、游客入口。

启动时会先恢复 Google 会话；若没有已登录的账号，则显示登录页。选择“游客登录”后可进入应用，游客状态仅在本次运行期间有效，下次重新打开仍显示登录页。游客可浏览公开模板并临时试用布光；打开“我的项目”“我的方案”“我的收藏”或尝试保存时，会看到“仅支持登录后使用”提示及“登录”“注册”按钮。点击模板爱心只会让图标轻晃并短暂显示“登录后可收藏”，不会打开登录页或改变收藏状态。体验登录后会返回刚才访问的模板或编辑页，游客试用项目也会转入本机项目列表。未进入应用前，首页及编辑等页面无法通过链接直接打开。

游客权限、临时试用数据和后端账号联调规则见 [游客权限与账号对接约定](AUTH_AND_GUEST_POLICY.md)。

项目、收藏和个人方案通过 AsyncStorage 保存在本机。邮箱登录／注册仍只模拟前端状态，**不会发送账号信息，也不会保存密码**。Google 登录接入了原生 Google SDK；配置 Google Cloud 的 iOS Client ID 并创建开发构建版后，可完成真实的 Google 账号授权并在个人页显示账号。云同步需接小组后端。相机、媒体导入、真实渲染和导出文件仍待小组模块接入，界面中已标注“示意／预览”。

## 配置 Google 登录（iOS）

1. 在 [Google Cloud Console](https://console.cloud.google.com/apis/credentials) 创建项目，配置 OAuth 同意屏幕，然后创建 **OAuth 客户端 ID → iOS**。
2. Bundle ID 填 `com.zhangyankai.lightstudio.rn`（和 `app.json` 一致）。得到的 Client ID 形如 `123456789-xxxx.apps.googleusercontent.com`。这是公开标识，**不是 Client Secret**。
3. 在本目录新建 `.env`，参照 `.env.example` 填入 `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID=你的客户端ID`。若改了 Bundle ID，应先改 `app.json` 再创建 Google 客户端。
4. 安装原生开发版并启动：

```bash
npx expo prebuild --clean
npx expo run:ios
```

Google 登录使用原生 SDK，在 Expo Go 中点按钮会提示切换到开发构建版。Client ID 或 URL Scheme 变更后，需要重新运行上述命令构建 iOS App。当前只读取 Google 的基本资料；要让云端把 Google 身份关联到小组账号，后端还需要自己的鉴权接口与服务端验证流程。

## 对接边界

| RN 页面 | 小组模块接入点 |
| --- | --- |
| 新建项目／导入素材 | 图片和视频选择器、相机权限、sourceAssetId |
| 布光工作台 | `SpatialRelightView` 原生预览、`getCapabilities`、`openScene`、`applyDraft`、状态事件 |
| 保存／继续编辑 | Project、LightingRevision、本地文件与版本提交 |
| 导出 | 原生渲染产物、相册／文件保存、分享 |
| Google 登录 | 已接入 Google 原生授权及会话恢复；待组员后端验证身份并建立应用账号 |
| 邮箱登录／注册 | 账号鉴权服务、会话恢复、云同步状态 |

正式对接时，先让组员确认 UI 的图片模式、多灯、色温和朝向能力；不支持的参数按文档返回 `UNSUPPORTED_CAPABILITY`，页面再隐藏或禁用对应控件。

## Apple 登录联调（2026-11-07）

已接入现有 relight-app 后端：POST /v1/auth/challenge → Apple 原生授权（nonce/state）→ POST /v1/auth/apple → SecureStore 保存应用会话。重启调用 GET /v1/me 验证；退出清除本机凭据并尽力 DELETE /v1/session，断网退出不等网络。断网恢复保留凭据，但不会宣称本次服务器验证成功。

Google 授权文件和交换逻辑未修改。邮箱仍为体验登录。Apple 成功后进入独立的账号数据空间，旧演示数据、Google 本机演示数据与游客草稿不会自动导入。项目 UI 仍使用 AsyncStorage；本次没有接入项目 SQLite 和云同步。AppleSession 的公开返回不包含 token，凭据仅保存在 SecureStore。

### Windows 本机验证

从本项目根目录运行，先编译兄弟后端（默认课程目录布局）：

~~~powershell
. '..\Development\tools\Enter-RelightApp.ps1'
pnpm.cmd server:build
Set-Location -LiteralPath '..\..\..\LightStudioRN'
npm.cmd run test:apple
npm.cmd run lint
node node_modules/typescript/bin/tsc --noEmit --incremental false
~~~

测试也支持 RELIGHT_BACKEND_ROOT 指向其他位置的 relight-app。测试使用 Node 26、独立临时 SQLite、真实 HTTP 服务与真实 RSA 签名验证；Apple 授权和 Apple 公钥来源替换为本地测试密钥，不代表真实 Apple 登录已验收。测试不修改已有数据库。

启动开发 API（保持终端打开）：

~~~powershell
powershell.exe -ExecutionPolicy Bypass -File scripts/start-apple-api.ps1
~~~

默认监听 127.0.0.1:3000，GET http://127.0.0.1:3000/health 应返回 ok。启动器从前端 app.json 读取 Bundle ID，设置 APPLE_AUDIENCE；开发数据位于 Development/data/apple-login-dev。没有测试登录后门，也不需要在聊天里提供 Apple 密码或私钥。

### 后续 iPhone 验证

1. 在 Apple Developer 为 com.zhangyankai.lightstudio.rn 启用 Sign in with Apple，并生成包含此次原生依赖和 entitlement 的开发构建。本次未改变 Bundle ID。
2. 从 .env.example 建立自己的 .env.local，填写 EXPO_PUBLIC_API_URL（API origin，不加 /v1）。优先 HTTPS。iPhone 上的 127.0.0.1 指手机自身，不能用作 Windows 服务地址。
3. 如用局域网 HTTP 调试，服务器以 -BindHost 0.0.0.0 启动，前端填 Windows 的局域网地址，并设置 LIGHTSTUDIO_ALLOW_LOCAL_HTTP=1 后重新构建。此开关仅用于开发，发布时必须关闭。需手机与电脑网络互通，按需要配置 Windows 防火墙；本次未改防火墙。
4. 使用开发构建而不是 Expo Go，点 Apple 登录；应在服务器验证成功后显示“Apple 账号 · 服务端已验证”。
5. 验证取消登录、关闭后重开、退出后重开、换另一个 Apple 用户、网络中断，以及在 Apple 设置中撤销应用授权。
6. 账号没有姓名/邮箱时显示“Apple 用户”，不把 Apple 资料当作已登录凭证。不自动合并游客数据。

配置参考：[Expo 58 AppleAuthentication](https://docs.expo.dev/versions/v58.0.0/sdk/apple-authentication/)、[Expo 58 SecureStore](https://docs.expo.dev/versions/v58.0.0/sdk/securestore/)。

## 当前任务：两个目录、本机联调，不使用服务器（2026-11-07）

本节优先于前面的云端/Apple 联调说明。今天只运行前端 + 手机内 SQLite/文件业务服务 + 原仓库算法。没有启动 Windows API，也不要求 ECS、域名或 Apple 登录。旧 Apple 登录代码保留，当前本机入口不恢复云端会话；请使用“本机联调（无需登录，可保存项目）”。

代码各自维护：
- LightStudioRN：页面、store、ProjectEditorScreen、Metro、Xcode App 配置。
- relight-app/src/integration/mobile.ts：只导出手机端本地服务和已有原生调用入口。
- relight-app/src/integration/ProjectBridge.ts：将真实项目/版本数据转换为页面摘要。
- relight-app/src/infrastructure：原来的数据库、文件和快照服务。
- relight-app/modules/spatial-relight：原算法，未修改。
- relight-app/server：云端代码，未修改、不运行。

不是把后端单独启动成一个本地 HTTP 进程；手机端业务 TypeScript 与页面一起进入 App，直接调用手机 SQLite 和文件系统。原生模块从 relight-app 的原路径被 CocoaPods 引入，没有复制算法到前端。

### Mac 连接步骤

两份目录都要放在 Mac。可以保持同级，例如：

~~~text
开发目录/
  LightStudioRN/
  relight-app/
~~~

Mac 需要取得本次修改过的两份代码；当前改动尚未提交/推送，不能仅拉取远端旧版本。不要带 Windows 的 node_modules、Pods、.env 或私人数据库。不要覆盖同学已有未提交的改动。

在 relight-app 安装原仓库环境并准备模型：

~~~sh
pnpm install --frozen-lockfile
gh auth status
pnpm models:fetch
~~~

Node/pnpm 版本参考后端 .node-version 与 package.json。模型是原私有 Release 的固定文件，下载脚本做哈希校验。当前 Windows 没有 DA3Small.mlpackage；Mac 需确认模型准备完成。原生要求 iOS 26 SDK 和 MetalToolchain，可按原仓库 README 配置，必要时执行 xcodebuild -downloadComponent MetalToolchain。

然后进入 LightStudioRN：

~~~sh
npm ci
node scripts/link-relight.cjs ../relight-app
npm run check:local
~~~

若后端目录不在同级，把 ../relight-app 换成其实际相对路径。link-relight 仅更新前端的 relight.config.json、TypeScript 别名和 package.json 原生模块路径，不修改后端或算法。Windows 当前记录的是 ../Development/code/relight-app，不应在 Mac 上盲目沿用。

前端现在新增 SQLite/文件依赖，并引入原生 SpatialRelight。已有仅前端的开发 App 需要重新生成/更新原生配置并安装 Pods：

~~~sh
npx expo prebuild --platform ios --no-install
cd ios
pod install
cd ..
npx expo start --dev-client
~~~

如果这台 Mac 使用 Bundler 管理 CocoaPods，将 pod install 换成其项目配置对应的 bundle exec pod install。不要使用 prebuild --clean；若同学在 ios 中有手写改动，应先保留这些改动并检查生成差异。

在 Xcode 打开 **LightStudioRN/ios 内生成的 .xcworkspace**，选择前端 App scheme 和 iOS 26 模拟器运行。这里不是打开后端的 Relight.xcworkspace。也可在另一个终端从 LightStudioRN 执行 npx expo run:ios。无需填写 EXPO_PUBLIC_API_URL；无需启动任何 server:start 命令。

首次安装 Pods 后应能看到 SpatialRelight。可在前端执行以下发现检查（这不是编译，也不是发布打包）：

~~~sh
npx expo-modules-autolinking resolve --platform apple
~~~

### 今天验收的范围

1. 打开 App，选择“本机联调”，进入首页。
2. 导入一张图片，点击照片放置灯位，调整强度、预览距离和颜色，再保存项目版本。这里展示的是布光方案示意，不会修改图片像素。
3. 改名，强制退出 App，再打开，确认名称、原图和已保存的灯位方案仍在。不要卸载 App 来测重开。
4. 删除项目，确认列表刷新。
5. 新建相机项目，确认进入原有原生编辑器；模拟器不应伪造 AR 结果。
6. 有真实 iPhone 时才验证：校准 → 放灯 → 调高度/强度/RGB → 保存 → 退出重开 → 原场景重定位 → 恢复历史并另存新版本。

当前仍未实现的算法能力不会由数据库自动补齐：图片实际补光、视频、多灯、色温、真正导出及真实模板转换。图片灯位方案会作为 `imageUV` 版本保存到 SQLite，但光圈只是前端示意，不是算法生成的补光效果；AR 的真实渲染与地图定位需要 iPhone。模板和收藏的完整业务联调不是今天已验收的内容。

### 检查结果与后续反馈

Windows 上前端 TypeScript、ESLint、本地路径检查通过；Expo Autolinking 识别到后端原路径的 SpatialRelight；后端类型/架构检查及 17 项相关本机测试通过。本轮没有执行打包/导出，没有运行云端 API。算法与 server 目录均保持不变。

未验证：Mac 上的 Pods 实际安装、Xcode 编译、模拟器运行和 iPhone AR。这些需要在同学的 Mac 执行。若失败，请提供报错文本、发生步骤、Xcode/iOS 版本及所选 scheme；不需要提供密码或密钥。
