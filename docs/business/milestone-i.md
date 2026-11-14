# 第一批：业务数据契约与可调用样例

日期：2026-11-04。对应任务 B01、B15 设计、B17/B11 交接与业务接口骨架。
本批提供可评审的约定与代码。团队的原生文件访问、数学转换和页面接入仍需相应负责人确认；没有替团队宣告已经完成联调。

## 运行与入口

从团队仓库根目录运行：

~~~sh
pnpm example:business
pnpm typecheck
pnpm lint
pnpm test
pnpm test:business-schema
~~~

Windows 可将 pnpm 换成 pnpm.cmd。团队 Node/pnpm 版本以 .node-version 和 package.json 为准。
example:business 通过仓库已有 Vitest 执行 runBusinessExample；它是普通异步函数，也可在其他测试中直接调用。
运行时会明确输出 MOCK ONLY，并依次演示图片项目、两个版本、旧 head 冲突、恢复计划、新版本、模板导入/缺参考和合成原生快照适配。

公共入口：src/core/business.ts。只导出业务类型、错误与校验，不会加载 React Native、Expo、数据库或 Mock。
样例入口：src/dev/business/runExample.ts、mockServices.ts、fixtures.ts。
生产 App.tsx 没有注册内存服务；架构检查禁止生产模块导入 src/dev 下的代码。
文件/云端/空间数学尚未实现的分支返回 NOT_IMPLEMENTED，不使用假成功代替功能。

可独立调用的最小代码如下，必须放在开发/测试上下文：

~~~ts
import { createMockBusinessServices } from '../../src/dev/business/mockServices';
import { imageAssetFixture, imageSnapshotFixture, workspaceFixture } from '../../src/dev/business/fixtures';

const services = createMockBusinessServices({ workspace: workspaceFixture() });
const sourceAsset = await services.assets.registerPrepared(imageAssetFixture());
const p = await services.projects.create({
  workspaceId: workspaceFixture().workspaceId,
  name: 'Portrait', sourceAsset, syncMode: 'localOnly',
});
const revisionId = await services.projects.commitRevision(p.projectId, null, imageSnapshotFixture());
const saved = await services.projects.getRevision(revisionId);
~~~

其中所有照片描述和快照均是合成输入，没有读取图片，没有启动原生引擎。实例销毁后数据丢失。
Mock 用于确认调用方式；真实持久化、账号和同步属于第二/四批。

## B01：共同字段与校验

| 约定 | 当前定义 |
|---|---|
| 业务接口版本 | BUSINESS_CONTRACT_VERSION = 1.0.0 |
| 灯光/模板格式 | schemaVersion = 1，未知正整数返回 UNSUPPORTED_SCHEMA_VERSION |
| 业务 ID | 不透明字符串；禁止空白、路径分隔符、冒号、控制字符；Mock 编号不用于生产 |
| 时间 | UTC ISO 8601，服务生成时统一毫秒格式；兼容原生无毫秒 UTC 输入 |
| 业务版本 ID | 每次正式保存生成新 revisionId，与 schemaVersion、数据库迁移版本分开 |
| 工作区 | WorkspaceDTO；accountUserId 可缺省，本地创建不要求登录 |
| 图片坐标 | imageUV：u 向右、v 向下，范围 0..1；zPreview 为独立预览值，不是米 |
| 世界坐标 | arWorld.positionM 为地图世界坐标中的米，必须关联本项目 mapId 与地图资产 |
| 朝向 | 归一化四元数 [x,y,z,w]，灯局部 -Z 为发光方向 |
| 颜色 | colorMode 为 rgb/temperature；输入互斥；RGB 为线性 sRGB，当前约定分量 0..1 |
| 强度 | 有限非负相对增益，不表示 lux |
| 已保存快照 | 完整 LightSnapshotDTO[]；同一快照不混用两种坐标；lightId 唯一 |
| 模板 | LightIntentDTO[]，含归一化 directionRelative、正 distanceScale、颜色/朝向/强度，不携带私人地图 |
| 可同步字段 | 明确允许列表；本机路径、临时 URI、签名 URL、凭据不进入项目和模板 |
| 异步失败 | Promise reject BusinessError；可用 isBusinessError(error, code) 分支处理 |

validateLightingSnapshot、validatePresetRevision、validatePreparedAsset、validateWorkspace 等接受 unknown，可用于不可信边界输入。
类型检查只保证编译时结构，不能代替运行时校验；校验器也不证明文件存在、hash 正确或原生真的应用了参数。

空项目可以暂时没有 head。空 lights 可表示清空后的效果；业务 DTO 允许，当前 AR 原生演示捕获依然要求一盏灯。
当前原生仅支持 arWorld、单灯、RGB、单位方向；业务 DTO 能表达未来模式，不表示现有引擎已经支持。

## Project：方法、返回与错误

所有 Repository 绑定当前工作区，ID-only 方法也必须检查归属。App UI 不直接操作 SQLite。
原有 create/get/updateMetadata/commitRevision 等签名保留，列表新增可选 pageSize。

| 方法 | 结果与语义 |
|---|---|
| list(workspaceId, cursor?, pageSize?) | {projects, nextCursor?}，updatedAt DESC / projectId DESC |
| create(input) | ProjectDTO；无素材也可创建；图片建要求已准备的持久素材 |
| get(projectId) | ProjectDTO；缺失/已删除/不可见数据不能读出 |
| listRevisions(projectId, cursor?, pageSize?) | {items, nextCursor?}，createdAt DESC / revisionId DESC |
| getRevision(revisionId) | 指定不可变版本 |
| prepareRestore(projectId, revisionId) | RestorePlanDTO；只读，不移动 head、不操纵引擎 |
| registerMap(map) / getMap(mapId) | 登记/读取不可变地图描述，检查同项目及资产归属 |
| updateMetadata(projectId, patch) | 只改 name/syncMode，不允许任意更改 head 或工作区 |
| commitRevision(projectId, expectedHead, snapshot, sourcePresetRevisionId?) | 新 revisionId；检查期望 head 后新增版本，再更新 head |
| remove(projectId) | 逻辑删除；cloud 项目保留删除任务，文件按引用另行清理 |
| observe(projectId, listener) | 首次同步通知当前值或 null，随后通知已提交变化；返回幂等 unsubscribe |

默认每页 20，最大 100。游标不透明、绑定查询；非法/跨查询游标返回 INVALID_INPUT。
列表只提供当前实时视图，不承诺数据修改时多页之间完全一致。
unknown ID、软删项目返回 NOT_FOUND；显式错误工作区返回 WORKSPACE_MISMATCH。
注册的资产/地图同 ID、同内容可重复调用，不同内容返回 INVALID_INPUT。

expectedHead 是调用者刚读到的项目 head，无版本时传 null；不能把原生 stateRevision 或云端 baseRemoteVersion 填进去。
两次保存都以同一 head 为起点，最多一次成功。失败不创建新业务历史，不更新 head，不发送成功通知。
无效输入在版本冲突之前校验；如同时无效且过期，先得到 INVALID_INPUT。

observe 当前只规定项目记录变化，不把原生灯光事件或所有同步状态塞进 ProjectDTO。
真实同步状态的订阅/展示在后续 Sync/前端接入中补充；本批没有实现云状态通知。
回调异常不应把已经提交的数据伪装成失败。页面卸载需取消订阅。

## B07：历史恢复分两步

1. prepareRestore 读取所选版本，返回 sourceRevisionId、当前 expectedHead、完整 snapshot、可选 map 和 requiresRelocalization。
2. ViewModel 展示或应用计划。AR 按旧 mapId 打开场景，等待重定位、重新校准，并将所选版本灯光应用到引擎。
3. 用户确认保存时，再捕获当前实际结果，然后调用 commitRevision 生成新版本；父版本为保存前的当前 head。
4. 准备后又发生其他保存，仍应返回 HEAD_CONFLICT；不要绕过 expectedHead。

计划不声明地图已经对齐。当前演示的 restoreLatest 只恢复最近原生存档，不等同于按项目选择任意业务版本。
如何把历史快照中的灯光应用到原生、如何准备相关地图引用，需前端/原生共同接入。
样例中再次提交计划数据是合成捕获的教学替身，不是原生恢复验收。

## Preset 与 B11：获取、导入、应用、保存分别处理

PresetRepository 补齐 get、listRevisions；保留 listMine/getRevision/saveFromLightingRevision/importRevision。
listMine 按最新模板版本时间 DESC / presetId DESC；版本列表按 createdAt DESC / presetRevisionId DESC。
importRevision 分配个人 ID，并可传 {name}，不覆盖外部模板版本或当前项目。
本批样例每次导入/提取创建独立个人模板；给既有模板追加版本的业务流程在第三批再扩展。

提取流程：已保存版本 → snapshot + SceneReferenceDTO → translation.extract → LightIntentDTO[] → 保存个人模板。
应用流程：模板版本 + LightSceneContextDTO → translation.resolve → LightDraftDTO[] → 原生 applyDraft → 捕获实际结果 → 保存项目版本。

转换返回是以下三种之一：
- {status:'resolved', value: ...}。
- {status:'missingReference', missing:[...]}，没有所需主体、尺度、图片基准或地图参考时返回；不保存模板、不改项目。
- {status:'unsupportedCapability', unsupported:[...]}，真实引擎能力不支持时明确返回。

Mock 只模拟 reference 为 null 时的 subject/scale 缺失；提供参考后返回 NOT_IMPLEMENTED。
它没有实现坐标/色温/旋转数学，也不会用固定灯光假装真实转换。
可以通过 createMockBusinessServices({workspace, translation}) 注入负责人实现；已保存结果仍需运行时校验。

需要转换负责人确认：
- directionRelative 的参考轴、方向含义与 imageUV 的 v 方向如何对应。
- reference 的原点、四元数、metersPerUnit / uvPerUnit / zPreviewPerUnit 从哪里取得。
- 缺主体/尺度等信息的逐项判断，输入与输出的边界和误差。
- 跨图片/世界场景转换、朝向与色温能力不足时应返回哪些 unsupported 项。
本批不自行猜测现场位置；确认后的数学约定再更新到此契约。

## Assets 与 B17：原生结果如何交给业务层

新增 registerPrepared({metadata, locator})，登记文件准备阶段的输出；metadata 是可同步信息，locator 只在本机使用。
真实 importToPersistentStorage 负责把临时素材变为持久文件；resolveLocalUri 负责解析已登记引用。
这些实际文件方法、hash 读取和上传在 Mock 中均为 NOT_IMPLEMENTED。

原生已有 CapturedSnapshot 包含：
- 实际 lights、mapId、schemaVersion、createdAt。
- appliedDraftSeq、stateRevision 等捕获版本。
- 本机 referenceImageUri。
- relight-map://<mapId>/world-map 或 /reference 的原生资产引用。

src/infrastructure/native/NativeSnapshotAdapter.ts 提供纯数据适配：
1. 调用者提供当前项目、工作区、预期草稿号和状态版本。
2. NativeArchiveAssetPreparer.prepare 由后续真实原生文件适配器实现，核验文件并产生业务资产 ID、元数据和定位信息。
3. adaptNativeSnapshot 检查版本、地图/资产归属、原生引用格式和业务字段；替换成业务资产 ID。
4. 显式拷贝允许字段，剔除 referenceImageUri、basePositionM、heightM、运行时版本等本机/演示信息。
5. 交给项目服务保存。实际文件读写和数据库事务由第二批接入。

原生 capture 不含 projectId；ViewModel 必须用其当前 session/context 关联正确项目。
适配器校验调用方给定的归属不能证明底层原生存档属于某个账号；真实 preparer 和 Repository 必须以受信会话及工作区校验。
原生归档 UUID 与业务项目 ID 是两种 ID，不得混用。

原生失败映射：
| 原生码 | 业务码 |
|---|---|
| STALE_CAPTURE / STALE_DRAFT / STALE_OPERATION / STALE_CONTEXT / STALE_SESSION | STALE_SNAPSHOT |
| MAP_NOT_READY / MAP_NOT_FOUND / MAP_ANCHOR_MISSING / LIGHT_NOT_PLACED | MAP_NOT_READY |
| UNSUPPORTED_MODE / UNSUPPORTED_CAPABILITY / UNSUPPORTED_LIGHT / UNSUPPORTED_ORIENTATION / AR_UNSUPPORTED | UNSUPPORTED_CAPABILITY |
| 其他或未知错误 | NATIVE_CAPTURE_FAILED |

mapNativeCaptureError 保留允许的码，不把原始错误消息、路径或 stack 直接交给可交换的错误 DTO。
Promise 拒绝与原生事件可能交错；真正页面接入仍由 ViewModel 按 session/epoch/版本处理。
快照适配成功还不是数据库保存成功，数据库保存成功也不代表云端确认成功。

## B15 与服务错误

数据库方案在 docs/database/README.md 与 schema-v1.proposal.sql。
本批只对新内存库验证 SQL 关系与回滚；无真实 SQLite Repository、持久文件适配器或迁移器。

统一错误常见处理：
- INVALID_INPUT：检查 details.field，不盲目重试。
- UNSUPPORTED_SCHEMA_VERSION：需要升级或明确的兼容策略。
- NOT_FOUND：刷新列表；不要当作空白新项目自动覆盖。
- WORKSPACE_MISMATCH：丢弃旧账号上下文，重新取得当前工作区。
- HEAD_CONFLICT：刷新 head/历史，保留用户草稿，再由流程决定重试。
- ASSET_UNAVAILABLE / MAP_NOT_READY：确认依赖文件准备成功。
- STALE_SNAPSHOT：读取最新原生状态，再捕获。
- NOT_IMPLEMENTED：调用了本阶段明确未实现的能力。

Auth/Community/Sync 沿用既有契约，未接入实现。对 cloud 项目样例会拒绝，不伪造同步队列或云确认。
第四批再补远端权限、opId 幂等、baseRemoteVersion、回执、冲突持久化以及账号切换隔离。

## 本批验收与下一步

已落地：共享类型/工作区/业务错误/校验、查询恢复与素材地图接口、内存样例、快照适配、数据库设计与可执行检查。
运行样例即可复现正常保存、旧 head 冲突、模板缺参考和合成原生交接。
原有入口与原生实现保持现有行为，本批没有把演示保存按钮改成数据库保存。

仍待团队确认：B17 实际 nativeArchive 文件访问与 hash/大小、图像模式原生能力；
B11 参考轴和数学实现；前端历史恢复与错误交互。文档和样例可直接用于评审，尚未声称各成员已确认。

第二批从真实 SQLite Repository、迁移、素材/地图持久化、版本保存事务开始，随后接入 ViewModel 与真机。


## 本次本机验证结果

2026-11-04，Windows，Node 26.11.1 / pnpm 11.25.0：
- pnpm typecheck：通过。
- pnpm lint：通过，包含生产代码与开发 Mock 的导入边界。
- pnpm test：6 个文件、76 项通过，包含原有 21 项。
- pnpm test:business-schema：12 组检查通过，使用内存库。
- pnpm example:business：完整演示通过。
- git diff --check：通过；App.tsx、ios、modules 和 pnpm-lock.yaml 无变更。

完整本机日志保存在 Development/.runtime/logs/relight-milestone-i-check.log，日志未纳入团队仓库。
本次没有编译或运行 iOS，也未宣称真实照片、地图文件、空间转换或云端链路已经验证。
当前工作在 codex/backend-development 本地分支，尚未提交或推送。
