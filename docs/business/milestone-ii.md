# 第二批：真实本机项目与版本持久化

日期：2026-11-04。对应 B02–B09、B12–B17；个人模板实现属于第三批，真实账号/上传/云同步属于第四批。
本批已写入真实 SQLite Repository、文件适配、项目列表/编辑器接入及原生归档文件描述接口。
Windows 上完成了真实磁盘数据库和文件测试、类型检查、架构检查与 iOS JS 打包。
Swift/Pods/Xcode 和 iPhone AR 链路仍需 Mac/真机验收，不能把 Windows 测试等同于该验收。

## 用户现在可以怎样操作

- 首页输入名称，新建 AR 项目；项目立即本机建档，不要求登录。
- AR 编辑器等待预览、扫描、校准、放灯和调整参数。
- 点击保存，先等最新草稿应用，再捕获实际原生结果，最后提交数据库。
- 只有数据库事务成功才显示“项目已保存到本机”。文件缺失、捕获过期、版本冲突或数据库错误都会保留旧 head。
- 首页查看项目列表、改名、删除和历史；列表及历史支持继续加载。
- 打开当前/指定历史版本，按其 mapId 恢复，等待重定位和重新校准，再应用该版本的完整灯光。
- “恢复此版本”先打开旧效果，尚不移动 head。用户再保存时产生新版本，旧历史保留。
- 从系统图片文件选择器创建图片项目，取消不建项目；素材复制到持久目录。当前能持久保存和查看原图，原生图片补光能力仍未实现。
- 技术演示入口保留，其原生演示存档与正式项目数据库分开。

## 主要代码位置

| 文件 | 作用 |
|---|---|
| src/infrastructure/storage/SqlDatabase.ts | 独立连接、串行访问、BEGIN IMMEDIATE/COMMIT/ROLLBACK |
| src/infrastructure/storage/migrations.ts | 新库迁移、同版本跳过、失败回滚、较新版本拒绝 |
| src/infrastructure/storage/schema-v1.json | 正式数据库迁移 1 的静态 SQL；供 Metro 打包 |
| src/infrastructure/storage/LocalStore.ts | 当前工作区的项目、版本、素材、地图和 outbox 写入 |
| src/infrastructure/storage/rows.ts | 数据库字段与业务 DTO 映射 |
| src/infrastructure/expo/openLocalStore.ts | 真正的 expo-sqlite 和 expo-file-system/crypto 适配 |
| src/infrastructure/expo/localServices.ts | 进程内共享初始化；失败可重试 |
| src/infrastructure/native/ProjectEditorSession.ts | 捕获结果适配与业务保存、当前 head 和历史恢复 |
| src/features/editor/ProjectEditorPort.ts | ViewModel 与业务保存服务的依赖边界 |
| src/features/project/ProjectListViewModel.ts | 查询、刷新、分页、改名、删除和取消订阅 |
| modules/spatial-relight/ios/Storage/SceneStore.swift | 按 mapId 导出原生文件描述和流式 SHA256 |
| src/dev/business/durableExample.ts | Node 上可调用的真实磁盘保存/重开示例 |

production App 不加载 Mock 或 Node 测试适配器。testing.ts 只供 Node 测试和开发示例。
B01 接口依然可从 src/core/business.ts 导入；完整 BusinessDependencies 中其他服务暂未提供，不能把 LocalStore 当成已完成账号/模板/社区的服务工厂。

## 存储与迁移

手机里的数据库：expo-sqlite 默认持久位置下 relight-projects.sqlite。
手机里的图片/媒体：Paths.document/RelightAssets/<assetId>.bin。
手机里的原生地图：Application Support/SpatialRelight/Maps/<mapId>/，由原生独占管理。

工作区自动本地创建，重启读回相同 ID。显式 workspaceId 必须已存在；所有 ID-only 查询也检查归属。
数据库文件名独立于之前电脑上的设计演示库，不会自动导入或改写它。

迁移在事务里执行。schema version 从 0 升到 1；重复启动不重复建表；迁移语句失败回滚数据结构及 user_version。
遇到更新版本的库直接报错，保留原文件。没有删库重建的“修复”分支。
正式迁移保存在源码，不再由 docs 中的 SQL 草案动态生成。以后新增迁移应保留 migration 1，不覆盖旧数据库结构。

## 保存的事务边界

1. ViewModel 等原生 acknowledge 最新草稿并检查 canSave。
2. 原生 captureSnapshot 归档地图和灯光；捕获失败不碰业务 head。
3. 文件准备器按原生 mapId 获取真实 URI、字节数、SHA256；不把地图二进制传给 JS。
4. 业务适配器校验版本与归属，剔除本机路径、运行时字段，生成 PreparedCommit。
5. LocalStore 在 SQL 事务之外检查所有依赖文件与 hash，并复制调用者输入，避免等待期间被修改。
6. 一个短写事务内重新检查工作区、expectedHead，登记资产/地图、新增全量版本、条件更新 head。
7. cloud 项目在同一事务登记同步任务；任何一步失败，全部数据库写入回滚。
8. 事务成功后发出本地变化事件，编辑器显示保存成功。网络请求不在事务内。

普通 commitRevision 接受已登记依赖；原生保存使用 commitPrepared，把新资产、地图和版本放在同一事务中。
本批实现持久 outbox，不发送网络请求。切回 localOnly 前若仍有未确认 cloud 操作会拒绝，避免隐藏待同步操作。

项目 observe 首次异步读取当前值，再通知最新已提交状态；取消订阅后丢弃在途结果。
它不保证每个中间通知都交给页面；完整历史由版本列表查询。原生灯光事件与数据库项目事件分别管理。

## 文件、失败与清理

导入先复制为 .pending，完成 hash 后重命名为不可变最终文件，再登记元数据。
文件准备或 SQL 登记失败时不返回成功；导入器尽量移除本次创建的暂存文件。
已发布素材按 ID 不可覆盖，读取/保存前检查文件内容是否符合元数据。
当前 JS 散列使用整缓冲，媒体导入上限 64 MiB；原生地图散列按 1 MiB 块流式读取。

失败捕获产生的新原生地图可能已经存在，但没有业务引用。它不改变业务 head。
项目删除使用 tombstone；历史、地图和文件保留。assets.remove 会拒绝仍被项目/地图引用的资产。
未引用文件暂时保留，避免误删共享文件或与原生归档服务竞态；本批没有自动全盘垃圾回收。
旧稿和引用清理、备份恢复及正式用户清空流程应在后续维护交付中制定。

## 原生接口与 Mac 接入

新增 getArchiveFiles(mapId)：
- 只接受 UUID 地图 ID，不接受任意路径。
- 先读取并校验已存在的不可变归档，再描述 world-map.archive 和可选 reference.jpg。
- 返回本机 URI、size、SHA256。
- 实际导出文件 hash 必须等于归档中的二进制 hash，否则报 CORRUPT_MAP。
- 描述仅供本机文件适配器使用，不进入项目/模板的可同步文档。

新增依赖：expo-sqlite 58.0.15、expo-file-system 58.0.13、expo-crypto 58.0.7。
旧开发构建不含新增模块/桥接入口，必须重新构建，单纯刷新 JS 不够。

在具备项目要求的 Mac 工具链上：
~~~sh
pnpm install --frozen-lockfile
pnpm models:fetch
rbenv exec bundle install
pnpm pods:storage
pnpm ios
~~~

原仓库 pnpm pods 会严格禁止依赖图变化。本批提供 pods:storage，仅允许固定的 ExpoCrypto/ExpoSQLite 添加：
- tools/local-storage-pods.json 固定版本与官方包内 podspec SHA256。
- 安装后校验本机 node_modules 对应来源、生成 Podspec checksum 和既有依赖图。
- 其他已有 Pod 的版本、来源、校验规则不放宽；默认 pnpm pods 保留原行为。
- CI 安装步骤使用这一明确入口。
- Windows 未生成新的 ios/Podfile.lock，也未伪造 CocoaPods 校验值。Mac 首次成功安装后应审阅并提交该锁文件；之后日常可恢复使用 pnpm pods。

新增 Swift host test 检查描述大小、hash、路径越界和篡改拒绝；它未在 Windows 运行。

## 本机验证入口

~~~sh
pnpm typecheck
pnpm lint
pnpm test
pnpm test:business-schema
pnpm example:local
pnpm exec expo export --platform ios --output-dir artifacts/milestone-ii-js
~~~

example:local 使用 Node 的真实 SQLite 和文件系统，在临时目录演示：
导入持久文件 → 建项目 → 保存两个版本 → 关闭数据库 → 重开 → 读取旧稿 → 保存为第三个版本。
输入图片/灯光是合成数据，SQLite/文件 I/O 是真实执行。结束清理该次临时目录。
用户测试数据库及私有图片不加入 Git。

测试覆盖真实重开、旧 head 冲突、不可变历史、工作区隔离、地图归属、文件缺失/篡改、
地图资产/版本/队列事务回滚、迁移失败、订阅取消、原生交接、恢复等待及保存屏障。
iOS JavaScript export 只验证 JS 打包，不编译 Swift/Pods，也不验证真实 AR。

## 真机验收仍需记录

- Mac 执行 pods:storage、host tests 和 iOS 开发构建，确认新增原生模块。
- iPhone 创建 AR 项目，放灯、保存、退出并终止 App，再打开同项目。
- 选旧版本，回到原现场重定位/重新校准，再保存为新版本，确认父版本和历史。
- 选择图片、取消选择、重启查看持久原图；不要将其视为图片补光已实现。
- 模拟磁盘失败、丢失地图或版本冲突，确认保留旧 head、草稿和可重试错误。

第三批继续个人模板管理与转换对接；第四批再实现账号、上传、HTTP API 与同步处理。


## 本次结果与已知诊断

Windows 实际完成：类型检查、架构检查、10 个测试文件共 97 项测试、12 组 SQL 草案检查、真实磁盘 example:local。
iOS JS/Hermes export 成功（721 模块、约 1.9 MB），此结果不包含 Swift 编译。
新增 Swift host test、Pods 入口与 Ruby 检查已写入，但本机没有 Mac/Xcode/Ruby，未声称执行通过。
本机检查日志在 Development/.runtime/logs/relight-milestone-ii-check.log。

额外在线 pnpm exec expo install --check 返回版本更新建议：
- 原有 expo 58.0.22 → 建议 ~58.0.23。
- 原有 expo-modules-core 58.0.29 → 建议 ~58.0.30。
- 原有 react-native-safe-area-context 5.10.1 → 建议 ~5.11.1。
这三个版本与原仓库相同，本批未升级。新增三个 Expo 模块与当前已安装 SDK 的 bundledNativeModules.json 完全对应。
在线版本建议检查没有通过；它与本机功能测试、锁定版本检查和 JS export 结果分别记录，不能统称全部检查通过。
升级既有 SDK/Core 时还需重新验证原仓库的原生 Podspec 固定校验，本批没有自动修改该基线。
