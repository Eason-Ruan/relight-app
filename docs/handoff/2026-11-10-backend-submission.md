# 2026-11-10 后端交付与提交说明

本次提交位于 `codex/backend-development`，基于小组 `main@da45d1a`。
只交付 `relight-app` 的手机端业务服务、云端 API、接入适配、测试和文档。
不包含 `LightStudioRN/`，不合并或覆盖同学的 `frontend-rn` 分支。

## 已经实现

| 范围 | 实现与入口 |
| --- | --- |
| 公共契约 | 项目、灯光完整快照、不可变版本、素材、地图、工作区、模板及同步操作，统一错误与校验。`src/core/business.ts` |
| 手机数据 | SQLite v1→v4 迁移、11 张表、持久文件、工作区隔离、项目 CRUD、列表、历史查询与通知。`src/infrastructure/storage/` |
| 保存与恢复 | expectedHead 并发检查、完整快照事务保存、失败回滚、历史恢复产生新版本、实际原生快照接入。`LocalStore`、`NativeSnapshotAdapter`、`ProjectEditorSession` |
| 个人模板 | SQLite 模板库、不可变历史、导入/查询/改名/删除、extract/resolve 接口注入与校验，缺参考明确报错 |
| 图片适配 | UV 灯光快照、颜色转换、灯类型/尺寸/柔和度存取、项目复制与显式导入账号、图片灯光组和收藏。`src/integration/`、`SqlPhotoGroups`、`SqlLibrary` |
| 身份与 API | Apple JWT 验签、挑战/会话、恢复/撤销、账号权限及隔离、HTTP 错误、私有素材上传下载。`server/`、`AccountService`、`CloudHttpClient` |
| 项目同步 | 持久 outbox、先上传依赖、按 opId 幂等重试、精确回执、远端版本冲突及历史保留、项目下载。`CloudSyncService` |
| 资料库/社区 | 收藏、图片灯光组及空间模板历史快照备份、重复恢复去重；社区模板检索/读取/导入/发布，不公开私人地图 |
| 云存储/维护 | 云 SQLite v2（9 表）、对象文件、完整性检查、备份恢复、部署模板、systemd/Nginx 配置 |
| 对外入口 | `src/integration/mobile.ts` 提供离线手机能力；`src/integration/cloud.ts` 提供可选账号/同步接入 |

根目录 App、项目/模板演示页面、CloudPanel 及 EditorView 是后端服务的调用与联调入口，随本次保留；它们不是拷入的 LightStudioRN 前端工程。
个人资料库是主动发起的快照备份/导入，不是自动双向同步。图片灯光参数可保存和布局复用，不代表算法已完成图片/视频重打光。

## 原生接入的准确范围

相对 main@da45d1a，此前为业务保存增加 `getArchiveFiles(mapId)`：SceneStore 只读返回原生拥有的地图/预览文件 URI、字节数和 SHA256，经 Registry、Expo Module 与 TypeScript 包装交给素材登记服务，并增加原生测试源码。本地 URI 不进入云端业务负载。
渲染、推理、AR 与 Core 算法实现没有改动。原生存储桥接需要 Mac 编译及真机验收，Windows TypeScript 测试不能替代这一项。

## 本次验证

2026-11-10 使用 Windows、固定 Node 26.11.1 重新运行 `pnpm check:handoff`，7 项全部通过：

1. TypeScript 类型检查。
2. 架构依赖边界检查。
3. 服务器 TypeScript 编译。
4. 22 个测试文件，191 项测试通过。
5. 初始数据库设计草案 12 项检查；正式迁移另由上述测试覆盖。
6. 编译后 HTTP 服务健康/鉴权/独占锁与维护检查。
7. 隔离 RSA 签名身份、素材、幂等/冲突、退出及备份恢复端到端检查。

可提交摘要见 [验证证据](../evidence/backend-handoff-20261110.json)。完整本机日志在 Git 忽略的 `artifacts/verification/`。
测试使用独立临时库和测试身份，不读写生产数据，不代表真实 Apple 授权已经通过。

## 部署状态与待完成事项

2026-11-10 已部署 ECS API：`https://8.138.39.187`，使用 systemd 非 root 服务、Nginx HTTPS、持久目录、定时备份及证书续期。
当日健康/鉴权、服务重启、备份恢复和续期演练已验证，详见 [部署记录](2026-11-10-integration-deployment.md)。本次提交推送不重新部署服务器。

- 为实际 Bundle ID 配置 Sign in with Apple、签名和真机验证；生产 `APPLE_LOGIN_ENABLED=false`。
- Mac 安装新增 Pods、重建 Xcode 开发版本，验证 SQLite、Keychain 及原生地图读取。
- 原生负责人提供真实 extract/resolve；当前仅接口、校验和接入，没有代写空间转换算法。
- 真机 AR、原场景重定位、跨设备地图导入原生 Runtime。
- 图片/视频真实重打光及成片导出；当前原生仍有单灯等能力限制。
- 前端负责人合入调用适配后联合验收；本次不发布前端本地改动。

## 如何取得这一版后端

建议克隆到新目录，避免覆盖已有未提交工作：

```bash
git clone --branch codex/backend-development https://github.com/Eason-Ruan/relight-app.git relight-app-backend
cd relight-app-backend
pnpm install --frozen-lockfile
pnpm check:handoff
```

先安装 `.node-version` 和 `package.json#packageManager` 指定版本。上述业务检查不需要 iPhone、模型或云端登录。
模型及 Mac 工具按根 README 准备；本分支新增存储与身份依赖，首次 Pods 安装使用 `pnpm pods:cloud`。
若前端仍为 GitHub frontend-rn@413176c，仅关联后端路径不等于完成全部新功能接线。本机此前验证过的前端适配未随此次发布，需前端负责人单独合入。
将实际后端目录交给前端 `scripts/link-relight.cjs`，不要依赖某台电脑的绝对路径。

## 文档入口

- [数据服务调用说明](README.md)
- [HTTP API 与请求样例](../api/cloud-v1.md)
- [最新数据库、字段、Mac 联调与 ECS 交接](2026-11-10-integration-deployment.md)
- [数据库设计及迁移位置](../database/README.md)
- [部署与回退](../ops/deployment.md)
- [验收矩阵](acceptance.md)

密钥、真实环境文件、私人数据库、素材、node_modules、构建产物和模型权重不属于本次提交。
