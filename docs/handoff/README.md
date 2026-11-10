# 数据服务接入与第五批交付

本次发布范围先看 [后端提交说明](2026-11-10-backend-submission.md)，该分支不包含 LightStudioRN。本文面向前端、原生/转换和后端接入者。业务契约为1.2.0，HTTP为/v1，手机SQLite为user_version=4，云SQLite为user_version=2；四个版本分别管理。

## 首次运行

课程Windows环境：双击Development/Start-Terminal.cmd，进入仓库并使用已固定的Node/pnpm。通用环境按根README和锁文件安装，不额外引入第五批依赖。

```powershell
pnpm.cmd install --frozen-lockfile
pnpm.cmd check:handoff
pnpm.cmd check:handoff --ios-export
```

第二条执行类型、架构、服务器编译、全部JS/TS测试、数据库设计检查和编译后HTTP服务自检；第三条额外导出iOS JavaScript。它们不连接用户数据库、不访问Apple登录、不下载模型。结果和逐项日志写入artifacts/verification/<运行编号>/，任一步失败则整体失败，未执行的步骤不能算通过。

自检不等于Swift编译或iPhone验收。Mac上的Pods、Xcode以及模型资源仍按根README和第二至四批说明准备。

## 代码导入与职责

下列路径以仓库根为基准。相对导入前缀根据调用文件位置调整。

| 使用者 | 文件位置/入口 | 职责 |
|---|---|---|
| 全体成员 | src/core/business.ts | 公共类型、错误和校验入口；不自动加载原生、UI或测试替身 |
| 前端 | src/features/project/models/contracts.ts | ProjectRepository接口；创建、查询、保存、恢复准备和通知 |
| 前端 | src/features/preset/models/contracts.ts | PresetRepository接口与不可变模板版本 |
| 前端 | src/infrastructure/expo/applicationServices.ts | applicationServices()提供本机服务和可选账号服务；账号切换后重新获取当前store |
| 前端 | src/infrastructure/expo/applicationServices.ts | accountCloudServices(auth)提供当前身份的sync/community/client，旧账号租约不可复用 |
| 原生接入 | src/infrastructure/native/NativeSnapshotAdapter.ts | 将实际原生快照和已准备的地图资源变成可保存业务快照 |
| 页面控制 | src/infrastructure/native/ProjectEditorSession.ts | 原生会话、捕获和正式保存的衔接 |
| 转换负责人 | src/features/translation/models/contracts.ts | LightTranslationService输入输出和能力限制 |
| 转换负责人 | src/infrastructure/expo/localServices.ts | 初始化之前configureLocalTranslation(provider)注册真实转换器 |
| 云端 | server/http.ts、CloudService.ts、CloudDatabase.ts | HTTP边界、权限/同步业务和云端持久化 |
| 运维 | server/maintenance.ts、maintenance-main.ts | 离线数据库和对象文件的校验、备份、恢复 |

仅类型导入示例：

```ts
import {BUSINESS_CONTRACT_VERSION, BusinessError} from './src/core/business';
import type {ProjectRepository, LightingSnapshotDTO} from './src/core/business';

// projects由App初始化入口或测试注入；此函数不自行打开数据库或原生会话。
export async function save(projects: ProjectRepository, projectId: string,
  expectedHead: string | null, snapshot: LightingSnapshotDTO) {
  return projects.commitRevision(projectId, expectedHead, snapshot);
}
```

实际完整调用样例：

```powershell
pnpm.cmd example:business
pnpm.cmd example:local
pnpm.cmd example:presets
pnpm.cmd example:api
```

| 样例 | 真正执行的部分 | 明确模拟的部分 |
|---|---|---|
| example:business | 业务契约和内存流程 | 内存存储、合成快照 |
| example:local | 磁盘SQLite/文件、关闭重开、保存冲突 | 原生捕获由合成数据代表 |
| example:presets | 模板真实SQLite、版本与项目来源 | 转换和原生能力使用测试替身 |
| example:api | 文档JSON请求回放，真实HTTP、SQLite、文件和权限 | 仅测试内注入Apple身份交换 |

没有真实Apple配置时，可以运行以上测试和无登录健康检查；不能用测试身份调用正在运行的生产API。生产入口没有测试登录接口。

## 请求与预期结果

- [HTTP协议](../api/cloud-v1.md)：路由、数据契约和错误。
- [可执行JSON请求集](../api/examples/cloud-v1-cases.json)：正常提交、重复请求、冲突、非法输入、未上传依赖、上传下载、跨账号访问等。
- [手工HTTP样例](../api/examples/local-requests.http)：健康、401、有效身份、创建和非法输入；真实凭据只在本机工具里临时填写。
- src/dev/handoff/ApiExamples.test.ts：逐条执行JSON，检查状态码、业务结果、requestId和日志无凭据泄露。expectedReceipt=conflict虽然HTTP为200，业务仍是冲突。

本地旧head冲突、模板缺参考和失败不改草稿的样例分别在前面三批测试中；不能把所有失败都改成HTTP网络错误。

## 对接时必须明确

1. 前端收集用户意图，ViewModel协调原生实际应用/快照，Project服务负责业务保存；原生不替项目推进head。
2. 正式保存完整实际灯光；图片UV/zPreview不当作米；颜色输入、模式、解析结果和转换版本保留。
3. 新地图先安全归档，再提交业务数据库。地图加载完成与现场重定位成功分开。
4. 模板导入、应用到草稿和正式保存分别执行；缺参考时返回missingReference。
5. 本机保存成功与云端确认分别报告；账号切换后重建依赖，不复用旧请求或同步队列。
6. 空间转换真实算法、跨设备地图导入适配尚未交付；不要把测试替身结果当成真实跨空间效果。

## 已知限制与外部验收

| 项目 | 当前边界 | 负责人/下一步 |
|---|---|---|
| Windows自动检查 | 可验证TS业务、真实SQLite/HTTP/文件、iOS JS打包 | 本批运行并记录结果 |
| Swift/Pods/原生构建 | Windows不能执行 | Mac负责人按固定依赖重建 |
| Apple/Keychain | 只有接入与签名逻辑的隔离测试 | 配置真实Bundle ID，iPhone登录退出/撤销验收 |
| 模板转换 | 接口、校验和注入已实现，算法未提供 | 转换负责人提供extract/resolve并做真机测试 |
| AR跨设备恢复 | 可上传下载地图字节，尚缺导入原生存档目录适配 | 原生补导入并真机重定位 |
| 外部部署 | ECS HTTPS API 已部署，Apple 登录暂未启用 | 见最新部署记录；待 Apple 配置与客户端联调 |
| App列表 | 服务有cursor，现有联调面板只展示第一页 | 前端可继续补完整分页体验 |

运维资料：[部署与回退](../ops/deployment.md)、[数据库维护](../ops/database-maintenance.md)、[接口调试](../ops/api-debugging.md)、[验收矩阵](acceptance.md)。

## 2026-11-10 实际联调与 ECS 部署

请先阅读 [本次部署和 Mac 联调记录](2026-11-10-integration-deployment.md)。当前手机数据库 v4，云端数据库 v2。Apple 真登录尚待开发者配置；HTTPS API 已上线。
