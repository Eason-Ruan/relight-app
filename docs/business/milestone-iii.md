# 第三批：个人模板库与转换接入

更新：2026-11-04。业务接口版本 1.1.0；灯光/模板 payload 的 schemaVersion 仍为 1，SQLite user_version 仍为 1。

本批完成用户负责的个人模板管理、持久化、版本保护和转换调用接入。转换负责人尚未提供真实 extract / resolve；生产 App 没有注册测试转换器。真实跨场景布光的算法正确性、参考采集和 iPhone 联调仍待相关负责人共同验收。

## 先理解四个不同动作

| 动作 | 结果 | 是否改变项目 |
| --- | --- | --- |
| 读取模板版本 | 获取确定版本的 LightIntent | 否 |
| 导入个人库 | 创建个人 Preset 和首个不可变版本，分配新的本地 ID | 否 |
| 应用模板 | 用当前场景参考 resolve，原生确认后变成现场草稿 | 仅改变当前编辑现场，不推进数据库 head |
| 保存项目 | 捕获原生实际结果，新建 LightingRevision，记录 sourcePresetRevisionId | 是；仍检查 expectedHead |

从项目存为模板读取的是“上次保存版本”，不会自动把尚未保存的预览当成已保存结果。先保存项目，再提取，可避免模板与实际保存效果不一致。

~~~mermaid
flowchart LR
  A[现场 A 已保存版本] --> X[负责人的 extract]
  X --> P[个人模板不可变版本]
  P --> R[负责人的 resolve]
  B[现场 B 主体/方向/尺度/地图参考] --> R
  R --> D[当前场景灯光草稿]
  D --> N[原生 applyDraft 确认]
  N --> C[微调后 captureSnapshot]
  C --> S[项目保存新版本及模板来源]
~~~

其中 extract / resolve 的箭头是已接好的调用边界，算法实现由转换负责人提供。没有参考时返回 missingReference；有有效参考却未配置负责人实现时抛出 NOT_IMPLEMENTED。

## 本批文件

| 文件 | 责任 |
| --- | --- |
| src/features/preset/models/contracts.ts | 个人模板列表、历史、导入、追加版本、改名/删除、从已保存项目提取的契约 |
| src/infrastructure/storage/SqlPresetRepository.ts | 真实 SQLite、工作区隔离、不可变版本、expectedHead 和事务 |
| src/features/translation/ValidatedLightTranslation.ts | 输入/输出校验、数据复制、能力限制；不执行空间算法 |
| src/features/preset/PresetApplicationService.ts | 获取模板和项目上下文，检查地图归属，准备草稿；不应用/保存 |
| src/infrastructure/native/ProjectEditorSession.ts | 接入编辑会话，绑定当前项目 head、地图、上次保存版本与模板来源 |
| src/features/editor/EditorViewModel.ts | 转换调用、原生确认、应用与保存分开、场景切换取消旧操作 |
| src/features/preset/PresetLibraryViewModel.ts / PresetLibraryView.tsx | 个人库列表/分页、历史、改名、删除、应用指定版本 |
| src/infrastructure/expo/localServices.ts | 在初始化前注入真实负责人实现 |
| src/dev/business/presetExample.ts | 真实数据库样例；转换结果和原生捕获均为测试替身 |
| docs/business/examples/preset-v1.json | 可直接导入的结构样例 |

第三批没有新增依赖或数据库表。沿用第二批的 presets / preset_revisions；已有第二批数据库不需要清库。第二批新增原生依赖的 Mac 安装步骤仍适用，见 milestone-ii.md。

## 前端调用

LocalStore.presets 提供以下服务：

~~~ts
const page = await store.presets.listMine(store.workspace.workspaceId);
const preset = await store.presets.get(presetId);
const version = await store.presets.getRevision(preset.headPresetRevisionId);
const history = await store.presets.listRevisions(presetId, cursor, 20);

// 导入的是 PresetRevisionDTO，不是含本地文件地址的整个项目。
const imported = await store.presets.importRevision(document, {name: '主光方案'});

// 更新产生新版本，不能覆盖旧版本。name 修改不改写历史灯光内容。
const next = await store.presets.commitRevision(imported.presetId, imported.presetRevisionId, {
  schemaVersion: 1,
  lightIntents: newIntents,
});
await store.presets.rename(imported.presetId, '新的模板名');
await store.presets.remove(imported.presetId);
~~~

参数中的 cursor 只能继续同一工作区、同一查询。默认每页 20，上限 100。列表按更新时间/ID 排序；历史按创建时间/版本 ID 排序，同一时间的版本以 ID 稳定排序，不把排序当作父子链。

保存模板时可以新建，也可以带 presetId / expectedHead 追加：

~~~ts
const result = await store.presets.saveFromLightingRevision(savedRevisionId, sourceReference, {
  name: '主光方案',
});
// 只有 result.status === 'resolved' 才会创建记录。

await store.presets.saveFromLightingRevision(savedRevisionId, sourceReference, {
  presetId,
  expectedHead: knownPresetRevisionId,
});
~~~

expectedHead 必须使用读取时看到的模板版本 ID。其他人/另一调用先更新后，此调用返回 HEAD_CONFLICT，不能覆盖对方的新 head。项目 expectedHead 与模板 expectedHead 各自独立。

删除是软删除：从个人库隐藏该模板，拒绝后续读取/追加；其旧版本仍留在数据库，已保存项目的完整灯光和来源引用保持有效。删除个人库条目不会抹掉项目历史。

## 转换负责人如何接入

实现 src/features/translation/models/contracts.ts 中的 LightTranslationService：

- extract(snapshot, reference)：完整已保存现场快照 → 可移植 LightIntent[]。
- resolve(template, sceneContext)：模板意图 + 目标场景参考/能力 → 目标现场 LightDraft[]。
- translateColor(input, capabilities)：显式颜色输入语义转换，报告转换版本或不支持原因。

这是同步纯函数接口。不能在其中访问相机/数据库/网络；需要异步采集的参考应先由调用方取得，再调用接口。

在 App 第一次 localServices() 之前注入。下面函数的 provider 参数必须是负责人交付的真实实现：

~~~ts
import type {LightTranslationService} from './src/features/translation/models/contracts';
import {configureLocalTranslation, localServices} from './src/infrastructure/expo/localServices';

export async function initializeWithTranslation(provider: LightTranslationService) {
  configureLocalTranslation(provider);
  return localServices();
}
~~~

已有服务初始化后再次配置会返回 INVALID_INPUT，防止同一编辑会话突然更换转换规则。底层测试/其他启动方式也可以 LocalStore.open({...options, translation: provider}) 或 openExpoLocalStore(archiveReader, provider)。

### 参考信息由谁提供

前端/参考采集负责人把经过确认的参考交给 EditorViewModel.setTemplateReference(reference)。当前界面尚无主体选取和尺度录入流程，需要负责人接入。后端不会把任意一盏灯的位置假定为主体位置。

- arWorld：mapId、主体参考 originM、方向 orientationQuat、metersPerUnit；位置是米。
- imageUV：主体参考 originUV、方向 orientationQuat、uvPerUnit、zPreviewPerUnit；UV 为归一化图片坐标。
- AR 参考的 mapId 必须对应这次操作的项目地图。提取时对应源保存版本，应用时对应目标编辑会话地图。
- 当前 AR 会话使用已保存地图建立应用上下文，因此需要先保存一次当前现场，取得该项目地图引用。
- 新建场景、原生 sceneEpoch 变化和退出编辑器会清除参考，必须重新提供；不能沿用上一现场的参考。
- 新的 captureSnapshot 会产生新的地图引用。再次提取/应用前，应提供匹配相应保存版本/当前地图的参考，不能仅替换旧 mapId 冒充重新计算。

setTemplateReference 不负责采集主体、估算尺度或判断现实环境是否匹配。原生追踪/重定位和 canSave 仍由原生状态决定。

### 不猜测、不静默降级的边界

~~~ts
type Result<T> =
  | {status: 'resolved'; value: T}
  | {status: 'missingReference'; missing: ('subject'|'scale'|'imageReference'|'worldMap')[]}
  | {status: 'unsupportedCapability'; unsupported: string[]};
~~~

空参考在负责人调用之前返回 subject / scale；AR 地图不匹配返回 worldMap。转换器也可进一步报告缺失项。参考格式非法则抛出 INVALID_INPUT。

包装器复制输入和结果，避免负责人函数意外改写项目快照/场景对象；严格检查模板和草稿字段、数值、四元数、单一坐标空间及灯光数量。转换不能悄悄丢灯。模板 DTO 不接受现场地图、绝对路径、URI、token 等额外字段。

当前引擎仅支持一盏 arWorld RGB 灯和单位方向。超过灯数/坐标/颜色/方向能力时返回 unsupportedCapability，不截断多灯或自动改成另一种颜色。实际算法应返回所有意图对应的灯光或说明无法转换。

## 编辑器的成功与失败

ProjectEditorSession.preparePreset / PresetApplicationService.prepare 不写数据库，不调用原生。EditorViewModel.applyPreset 先处理已有草稿，再准备模板、提交 applyDraft；只在当前 session/epoch 的相应草稿序号得到原生确认后记录模板来源。应用按钮不会自动调用项目保存。

微调后点击保存，由原生 captureSnapshot 提供实际快照，再沿用第二批的文件验证和事务保存。LightingRevision.sourcePresetRevisionId 指向应用时的确切模板版本，后续更新模板不会改变已保存项目。

缺参考、未配置转换器、不支持能力或转换非法，不应用新模板，也不写新版本。原生明确拒绝且权威状态确认没有应用时，保留原草稿和原模板来源。若原生调用结果不确定，重新读取权威状态；不能证明来源时清除来源标签并显示错误，不谎报成功或强行回滚现实引擎状态。

晚到的转换/原生结果在退出或场景变化后被忽略。模板库刷新与退出也会取消过期的列表/历史显示结果。数据库已经完成的有效提交不会因为界面卸载而被撤销。

## 可运行样例和检查

在 Development/Start-Terminal.cmd 打开的终端中：

~~~sh
pnpm example:presets
pnpm typecheck
pnpm lint
pnpm test
pnpm test:business-schema
pnpm exec expo export --platform ios --output-dir artifacts/milestone-iii-js
~~~

Windows 可使用 pnpm.cmd。

example:presets 在临时目录建立真实 SQLite 和合成存档，结束后清理。流程为：保存 A → 缺参考失败 → 注入测试替身提取模板 → 保存 B → 用显式参考准备 B 草稿 → 提交合成“原生已捕获结果”及来源 → 更新模板 → 关闭数据库重开。检查 B 的来源仍为旧模板版本，准备操作不移动 head，外项目地图被拒绝，重开未配置转换器时报 NOT_IMPLEMENTED。

正向 extract / resolve 使用固定输出的测试替身，不包含空间运算。此样例证明业务/存储接线，不证明 A/B 的真实世界坐标或补光效果正确。所有测试替身都在开发样例/测试中，App 不导入 src/dev。

自动验证覆盖模板导入/重开、并发 head 冲突、不可变版本、工作区、事务失败、软删除引用、通知、缺参考/缺实现、转换结果校验、编辑器原生确认/拒绝/取消、来源保存和界面异步刷新。本批执行结果见下方最终验证记录。

## 仍待联调

1. 转换负责人交付真实实现，明确主体/方向/尺度定义与计算规则。
2. 前端与参考采集负责人提供参考输入流程，按 session/epoch/地图正确失效。
3. 在 Mac 编译并重建第二批要求的新开发构建；iPhone 验证导入、模板提取、跨现场应用/微调、捕获保存、关闭重开。
4. 真实图片补光、多灯、方向/色温由原生能力后续支持；本批没有扩展渲染器。
5. 账号、云端同步、社区检索与发布属于第四批，当前个人库仅本机可用。

## 2026-11-04 Windows 验证结果

| 检查 | 结果 |
| --- | --- |
| pnpm typecheck | 通过 |
| pnpm lint | 架构边界检查通过 |
| pnpm test | 14 个测试文件，128 项通过 |
| pnpm test:business-schema | 12 项数据库设计草案检查通过；不打开用户数据库 |
| pnpm example:presets | 真实 SQLite/合成原生存档/固定转换替身流程通过 |
| iOS JavaScript/Hermes 导出 | 通过；726 模块，bundle 1,978,237 bytes |
| git diff --check | 清理测试末尾空行后通过 |

日志：Development/.runtime/logs/relight-milestone-iii-check.log。导出产物位于仓库 artifacts/milestone-iii-js，已被 Git 忽略。

Vitest/Vite 提示未来原生配置加载方式会变化；当前执行通过。Git 提示 Windows 的 LF/CRLF 自动转换；格式检查通过。

本次未在 Windows 编译 Swift、运行 iOS 宿主测试或 iPhone 真机。原仓库 11 月 3 日的 Mac 构建记录是旧基线，不能代替第二/第三批变更后的原生验证。第二批已记录的 SDK 在线更新提示仍属独立待处理项，本批未更新既有 Expo 核心版本。
