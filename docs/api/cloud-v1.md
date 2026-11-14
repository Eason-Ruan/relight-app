# HTTP API v1

API origin 不带 /v1。除健康检查与 Apple challenge/login 外，全部接口都要求 Authorization: Bearer <sessionToken>。服务器从 token 确定账号，不信任客户端自报 userId。

JSON 请求 Content-Type: application/json；文件上传为 application/octet-stream。所有响应默认 no-store，并附 X-Request-Id。错误：

~~~json
{"error":{"code":"UNAUTHENTICATED","message":"请先登录。"},"requestId":"..."}
~~~

| 接口 | 请求 | 成功结果 |
| --- | --- | --- |
| GET /health | 无 | 200 {status:"ok",apiVersion:"1"} |
| POST /v1/auth/challenge | 无 | 201 {challengeId,nonce}，5 分钟有效 |
| POST /v1/auth/apple | {challengeId,identityToken} | 200 {token,expiresAt,user:{userId},workspaceId} |
| GET /v1/me | Bearer | 200 {user,workspaceId} |
| DELETE /v1/session | Bearer | 200 {signedOut:true}；撤销当前 session |
| POST /v1/assets | AssetDTO，账号工作区必须匹配 | 201 {assetId,objectKey,ready}；ready=true 已重新核验文件 |
| PUT /v1/assets/:assetId/content | 原始字节 | 200 {assetId,objectKey}，SHA-256/大小必须匹配 |
| GET /v1/assets/:assetId/content | Bearer | 200 原始字节，含 Content-Length 与 X-Content-SHA256 |
| POST /v1/sync/operations | CloudMutation | 200 acknowledged 或 conflict，见下 |
| GET /v1/projects | 可选 cursor | 200 {projects:CloudRecord[],nextCursor?}，最多 50 条 |
| GET /v1/projects/:projectId | Bearer | 200 {remoteVersion,document}；包含软删除墓碑 |
| GET /v1/community | q、可选 cursor | 200 {presets:CommunityPresetDTO[],nextCursor?}，最多 50 条 |
| GET /v1/community/revisions/:id | 公开 presetRevisionId | 200 PresetRevisionDTO |
| POST /v1/community | {name,revision:PresetRevisionDTO} | 201 {publicationId}，重复相同私人版本返回原 ID |

cursor 是上一页返回的最后 ID；查询条件 q 必须保持相同。社区结果目前按 publicationId 稳定排列，并非按热度或发布时间。手机业务层的本机列表使用另一种不透明 cursor，两者不可混用。

CloudMutation / CloudDocument / CloudRecord 类型位于 src/features/cloud/models/contracts.ts，实际字段以严格运行时校验为准：

~~~ts
interface CloudMutation {
  opId: string;
  projectId: string;
  targetRevisionId?: string;       // 必须与 document.project.headRevisionId 一致
  baseRemoteVersion: string|null; // 第一次为 null，重试不改
  kind: 'upsert'|'delete';
  document: {
    project: ProjectDTO;          // syncMode 固定 cloud
    revisions: LightingRevisionDTO[];
    maps: ARMapDTO[];
    presets: PresetRevisionDTO[];
    assets: AssetDTO[];
    deletedAt?: string;          // 当且仅当 kind=delete
  };
}
~~~

document 包含完整祖先/分支版本和相应素材、地图、模板来源。不能发送本地 locator、URI、私密字段或签名 URL。服务器会检查父版本、head、地图、素材类型、工作区和不可变内容。

提交成功：

~~~json
{"status":"acknowledged","opId":"op-001","projectId":"project-001","targetRevisionId":"revision-001","remoteVersion":"server-generated-version"}
~~~

版本冲突也是 200，表示操作已得到确定的业务结果，不能当作成功确认：

~~~json
{"status":"conflict","opId":"op-001","projectId":"project-001","targetRevisionId":"revision-001","remoteVersion":"current-server-version"}
~~~

同一账号的相同 opId + 相同规范化请求返回同一持久回执。相同 opId 更换内容返回 400。冲突解决必须读取新远端、保留历史、分配新 opId；不能修改已提交操作的 baseRemoteVersion。

metadata-only 项目还没有 head 时，targetRevisionId 不出现。删除项目也携带完整历史和墓碑；未确认操作仍需其依赖文件。

常见失败：

| 情况 | 结果 |
| --- | --- |
| 缺失/过期/已撤销 token | 401 UNAUTHENTICATED |
| 另一账号的项目或素材 | 404 NOT_FOUND，不泄露存在性 |
| 未登记依赖素材 | 404 NOT_FOUND |
| 登记后未完成上传、非法 DTO、重复 opId 改内容 | 400 INVALID_INPUT |
| 上传哈希/大小不匹配 | 400 INVALID_INPUT，文件不发布为 ready |
| 已上传文件丢失或损坏 | 409 ASSET_UNAVAILABLE |
| Apple nonce 已使用/过期、签名/issuer/audience 不匹配 | 401 UNAUTHENTICATED |
| 登录接口超过每 IP 每分钟 30 请求 | 429 RATE_LIMITED |
| 服务端存储失败 | 500 STORAGE_FAILURE，客户端不会收到原始 SQL/路径 |
| Apple 公钥临时无法取得 | 503 NETWORK_FAILURE |

单文件 64 MiB，JSON 8 MiB；项目版本/地图/模板引用各最多 1000，素材最多 3000。超出失败，不做静默截断。

没有生产测试登录接口，也不会把任意本机用户名当成服务器身份。可运行的正常/冲突/网络/权限样例在 src/dev/cloud/CloudIntegration.test.ts；运行 pnpm test:cloud。示例中只有 Apple 交互注入测试替身，HTTP/DB/文件是真实实现。

## 第五批可执行请求样例

[JSON请求与预期结果](examples/cloud-v1-cases.json)由src/dev/handoff/ApiExamples.test.ts逐项真实HTTP回放；运行pnpm example:api。覆盖正常、重复、冲突、非法输入、未传依赖、上传下载与账号隔离。身份替身只在测试进程注入。

[手工请求](examples/local-requests.http)的受保护接口需要真实Apple登录会话。无配置时仅健康/401检查可执行。错误响应与X-Request-Id使用同一requestId，服务端脱敏日志补充失败code和durationMs。


## 2026-11-10 增补

- GET /v1/config 无需登录，返回 auth.apple 和 limits.assetBytes。
- APPLE_LOGIN_ENABLED=false 时 POST /v1/auth/challenge 和 POST /v1/auth/apple 返回 503 / UNSUPPORTED_CAPABILITY。
- POST /v1/library 保存账号私有 LibrarySnapshot，按规范化内容哈希幂等，返回 backupId/createdAt。
- GET /v1/library 返回当前账号最多 100 个备份摘要；GET /v1/library/:backupId 读取快照。
- LibrarySnapshot 的 schemaVersion 为 1，含 workspaceId、favorites、photoGroups、presets（含每个模板全部历史版本）。
- 单资料库快照 1 MiB；1000 个组/模板/收藏条目；每账号最多 100 个不同内容快照。空间模板继续严格拒绝私人地图或文件地址。
- 图片灯光的可选 photoAppearance 包含 kind、areaSize、softness，只允许 imageUV。原生算法能力没有变化。
- 完整字段校验见 src/features/cloud/library.ts，部署说明见 ../handoff/2026-11-10-integration-deployment.md。
