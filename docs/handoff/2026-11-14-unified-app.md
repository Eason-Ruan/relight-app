# 单仓库整合 · 2026-11-14

## 来源与运行结构

新分支 `codex/unified-app-20261114` 合并：

- 前端接入版 `codex/frontend-integration-20261112@2457a57`。
- 后端交付版 `codex/backend-development@e080805`。

保留双方提交历史；main 与各原分支不改写。只需克隆本分支一次。

```text
relight-app/
  LightStudioRN/            产品 Router 页面与状态，使用自己的 npm 锁文件
  src/features/            原有 View / ViewModel 与业务契约
  src/infrastructure/      SQLite、文件、账号与同步适配
  src/integration/         产品 UI 使用的业务入口
  modules/spatial-relight/ ARKit / Core ML / Metal
  server/                  云端 API，可独立部署
  ios/                     原技术演示与宿主测试
```

产品前端直接使用 `../src/integration` 和 `../modules`。移除外部目录配置及 link 脚本；
Metro、TypeScript、原生自动关联与协议测试固定使用当前仓库。根目录默认命令启动产品界面。
保留两份现有依赖锁文件；根目录 pnpm 管业务/服务器工具，LightStudioRN 内 npm 管 UI。
根类型检查排除产品子工程，产品单独严格检查，统一 check:integration 串联二者。
CI 也执行统一检查和产品 JS/Hermes 导出。旧 iOS CI 仍验证原生宿主，不表示新产品原生 UI 已验收。

## 与 main 框架的关系

后端扩展 main 的 features/DTO/原生适配边界。产品前端另建 Expo Router 和 React Context 应用；
store.tsx 同时负责状态与多项服务编排，未完全按原 main 的 View / ViewModel 分工拆分。
本次统一代码来源和构建入口，继续复用业务服务与 AR EditorViewModel；不重新复制业务层。
产品状态层后续应逐功能提取 ViewModel，单独验证账号与生命周期行为。

## 验证

2026-11-14 在本机 Apple Silicon Mac、固定 Node 26.11.1 / pnpm 11.25.0 实际执行：

- `pnpm check:integration` 通过：业务与服务器类型、架构、22 个文件/191 项测试、数据库草案 12 项、隔离 HTTP/云端端到端检查；前端路径/严格类型/lint；Apple 协议 10 项全部通过。
- `pnpm app:export` 通过：实际产品入口 `expo-router/entry.js`，1775 模块、42 个资源，Hermes bundle 约 4.8 MB，位于忽略的 `LightStudioRN/dist/`。
- 产品目录 `expo-modules-autolinking resolve --platform apple --json` 识别到当前仓库 `modules/spatial-relight/ios`，以及产品依赖中的 SQLite / SecureStore。
- Swift 核心回归 `swift test --disable-sandbox --package-path modules/spatial-relight`：41 项全部通过，使用临时编译缓存。
- `git diff --check` 通过，无合并冲突。

检查使用隔离临时数据；未运行云端部署或真实账号授权。未执行产品版 Pods 安装、完整 Xcode 构建、模拟器 UI 或 iPhone AR 验收。
历史 Windows 检查和旧模拟器记录不作为本次原生构建结果。

## 尚未完成的产品能力

真实图片/视频重打光及成片导出、真实空间模板 extract/resolve、跨设备原生地图导入、
真实 Apple/Keychain/多设备弱网及新产品 iPhone AR 验收仍保持原交付边界。
线上 API 配置字段与提交源码存在差异，部署版本追溯需另行核对；本次不部署服务器。
