# 当前数据库状态（2026-11-10）

手机 SQLite v4（11 表），云 SQLite v2（9 表）。正式手机迁移在 src/infrastructure/storage/schema-v1.json 至 schema-v4.json 与 migrations.ts，云迁移在 server/CloudDatabase.ts。表说明见 [最新交接](../handoff/2026-11-10-integration-deployment.md)。下方 SQL 为历史草案，不用于覆盖现有数据库。

# 后续更新：第二批已落地
正式迁移在 src/infrastructure/storage/schema-v1.json 和 migrations.ts。下文保留第一批设计记录；真实实现与验证见 ../business/milestone-ii.md。

# B15：本地数据库设计草案

日期：2026-11-04。此目录属于第一批设计交付。schema-v1.proposal.sql 仅用于新空库的设计验证，尚未接入 App，也不是已安装的迁移。
它沿用前期 8 表草案，并对齐当前业务契约、原生归档引用与空灯光快照。
本次没有改动 Development/data/databases 中已有的演示库。

## 记录怎样关联

~~~mermaid
erDiagram
  workspaces ||--o{ projects : owns
  workspaces ||--o{ assets : owns
  workspaces ||--o{ presets : owns
  projects ||--o{ lighting_revisions : saves
  projects ||--o{ ar_maps : archives
  assets ||--o{ ar_maps : stores_files
  ar_maps o|--o{ lighting_revisions : locates
  presets ||--o{ preset_revisions : versions
  preset_revisions o|--o{ lighting_revisions : inspires
  projects ||--o{ sync_operations : queues
~~~

| 表 | 内容 | 对外契约 |
|---|---|---|
| workspaces | 本地工作区、可选账号关联 | WorkspaceDTO |
| assets | 元数据、局部定位信息、可选对象 key | AssetDTO / PreparedAssetDTO |
| projects | 名称、素材、当前版本、同步模式、软删除 | ProjectDTO |
| lighting_revisions | 完整 lights_json、父版本、可选地图及模板来源 | LightingRevisionDTO |
| ar_maps | 项目与地图文件/预览图的关联 | ARMapDTO |
| presets | 个人模板名称和当前版本 | PresetDTO |
| preset_revisions | 完整 light_intents_json | PresetRevisionDTO |
| sync_operations | 待处理操作、目标版本、依赖资产和状态 | SyncOperationDTO + 本地处理元数据 |

业务 ID 为 TEXT；时间保存 UTC。字段以 snake_case 存储，Repository 映射到 camelCase DTO。
所有版本保存全量灯光，当前版本通过 projects.head_revision_id 指向；旧版本不可原地更新。

## 数据库与文件分别存什么

图片、视频、地图与模型二进制保存在持久文件目录。数据库只登记元数据与引用。
AssetDTO 是可交换的元数据；PreparedAssetDTO 的 locator 只在本机使用：
- relativePath：以 App 持久目录为根的安全相对路径。
- nativeArchive：原生 mapId 加 worldMap/reference 部件，由后续原生文件适配器解析。
- 云端仅有素材时可以暂时没有本机 locator，object_key 是有权限对象的标识。

SQL 将 locator 分为 locator_kind/local_relative_path/native_map_id/native_part；
检查约束保证两类定位字段不混用。安全路径、文件存在、类型、大小和 hash 的实际校验仍由适配器负责。
native_map_id 是原生归档定位值；它不代替 ar_maps 的项目归属校验。
可同步 Project/Preset 中不放本机地址、relight-map://、签名 URL 或凭据。

lights_json / light_intents_json 只接受 JSON 数组；数组项的坐标、颜色、数值和 schemaVersion 由业务校验器检查。
space 是数据库派生列：AR 有 mapId，设 arWorld；图片有灯时设 imageUV；无地图且无灯时可以为 NULL。
空项目不要求立即有版本；空灯光数组可表示清空后的效果。当前原生演示仍要求放灯才能捕获。

## 查询与索引

- 项目列表：workspace_id + deleted_at + updated_at DESC + project_id DESC。
- 版本列表：project_id + created_at DESC + revision_id DESC。
- 模板列表：workspace_id + deleted_at + updated_at DESC + preset_id DESC；第一版 updated_at 与最新模板版本时间一致。
- 模板版本：preset_id + created_at DESC + preset_revision_id DESC。
- 按项目查地图、按状态查同步任务另有索引。

分页为游标方式，默认 20、最多 100，不承诺编辑过程中的跨页快照隔离。
同一时间用 ID 作为稳定的次排序。时间应由写入服务统一输出毫秒 UTC 格式。
游标绑定查询与工作区，不能拿项目游标查版本。Mock 游标只是教学实现，正式存储需校验相同查询作用域。

## 提交与迁移设计

1. ViewModel 等待原生参数应用，捕获实际快照；原生先归档地图文件。
2. 文件适配器确认可读取、大小和 hash，业务适配器只输出允许的 DTO 字段。
3. 开始短数据库写事务，检查项目工作区、expectedHead 和依赖资产。
4. 登记需要的资产/地图；新增版本；条件更新 head。更新行数必须为 1。
5. cloud 项目同时写入持久 outbox，localOnly 不入队。
6. 提交后才通知本机成功；网络上传在事务外进行。失败回滚数据库，保留旧 head 和草稿。

文件系统与 SQLite 没有共同原子事务。已经准备但未引用的文件，需要第二批实现暂存/引用清理策略。
独立 registerPrepared/registerMap 只是登记入口；真实 commit 内仍应重新核验所有权和可用性。准备阶段留下的孤立元数据不代表版本提交成功。

三个版本独立：
- BUSINESS_CONTRACT_VERSION：业务接口约定。
- snapshot.schemaVersion：灯光/模板字段格式。
- PRAGMA user_version：本机表结构迁移版本。

第二批再实现迁移器：新库从 0 迁至 1；同版本不重复建表；每条迁移在事务中执行并更新 user_version；失败回滚；未知较新版本明确拒绝。
不要在已有数据库上直接运行本 SQL。不得通过删库重新建表来假装迁移成功。
云端数据库及其权限、幂等、迁移以后单独设计，不要求照搬本 SQL。

## 已验证及仍待实现

运行 pnpm test:business-schema，会使用 Node 自带 SQLite 创建内存库，检查外键、不可变版本、JSON、地图归属、expectedHead 回滚、outbox 事务与完整性。
此检查不会打开实际用户数据库；不代表 Expo SQLite 接入、文件持久性或 iPhone 联调已经完成。

第二批需补：真实 Repository、Expo SQLite 适配器、迁移器、文件准备/清理、删除后的引用回收、设备验证。
后续需补：个人模板更新版本流程、公共模板缓存与来源映射、工作区账号迁移、远端版本、冲突记录与同步回执持久化。
目前 sourcePresetRevisionId 仅引用本工作区个人模板版本；社区模板需先按既定导入流程进入个人库。
同步 dependsOnAssetIds 的 JSON 数组没有逐项外键，服务必须验证每个 ID；SQLite 外键不能替代账号鉴权。

## 第四批运行版本

设计草案 schema-v1.proposal.sql 仍是第一批的历史方案。当前本机运行迁移包括 src/infrastructure/storage/schema-v1.json 和 schema-v2.json，user_version=2；升级不清空项目/模板。
第二版加入账号工作区唯一索引、项目远端确认指针、固定 outbox payload/request、顺序/租约/重试和 superseded 标记；旧版本保留。

服务端使用独立的 server/CloudDatabase.ts，schema version 1，包含 users、challenges、sessions、assets、projects、operations、project_versions、publications。手机与服务器不共享 SQL 文件。
服务端按账号鉴权，sessions 只保存 token 哈希。项目版本和回执以 JSON 固定存储，文件本体位于私人 objects 目录；部署和同步约束见 ../business/milestone-iv.md。
