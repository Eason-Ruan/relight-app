# 第四批：账号、本机可运行的云 API、同步与社区模板

日期：2026-11-05。按用户确认，本批先交付本机服务与部署配置，不部署外部服务器，不配置真实 Apple 开发者账号。

业务契约 1.2.0；HTTP API /v1；手机业务 SQLite user_version=2；服务端 SQLite user_version=1。它们是四种独立版本号。

## 已实现的范围

| 任务 | 实现 |
| --- | --- |
| B18 / B19 | Apple 原生登录接入、服务端验签、nonce 防重放、30 天 opaque session、安全凭据存储、身份恢复、退出撤销、独立账号工作区、旧请求取消 |
| B20 | Node HTTP 服务、持久 SQLite、权限校验、结构化错误、健康检查、本机启动器与容器/HTTPS 部署模板 |
| B21 | 文件元数据登记、流式上传、SHA-256/字节数验证、持久对象、带登录权限的下载；模板发布不传原图/地图 |
| B22 | cloud 项目保存与不可变 outbox 同事务；冻结项目/历史/依赖；先上传依赖，后提交项目 |
| B23 | 固定 opId 和固定请求，服务端操作指纹/持久回执，重复请求不重复保存；回执逐操作匹配 |
| B24 | baseRemoteVersion 乐观并发检查，冲突阻塞后继操作，选择本机/云端当前效果时保留双方历史，解决结果重新排队 |
| B25 | 社区检索、公开版本读取、个人库导入、显式发布；公开版本分配新 ID，只含可移植 LightIntent |

App 已接上账号与云备份面板、项目同步状态、启用单个项目备份、冲突选择、云端资料下载、社区搜索与导入、个人模板发布。未配置 API 地址时继续使用本机模式。

这是完整可运行的业务/服务端实现。Apple 真登录、Keychain、Pods、Docker/HTTPS 和 iPhone 界面仍需对应运行环境验收，不能以 Windows 测试替代。

## 本机怎么运行

所有开发内容仍在 Development 目录中。

~~~text
Development/
  code/relight-app/
    server/                     服务端源代码
    src/infrastructure/cloud/   手机侧账号与同步服务
    artifacts/server/           编译产物，Git 忽略
  data/cloud-server/
    cloud.sqlite                启动后创建的云端业务数据库
    objects/                    启动后创建的上传文件
  .runtime/logs/                本机检查记录
  Start-Cloud-Server.cmd         双击编译并启动
  tools/Start-Cloud-Server.ps1
~~~

双击 Development/Start-Cloud-Server.cmd，终端保留运行即代表服务运行。默认仅监听本机 127.0.0.1:3000；关闭终端或 Ctrl+C 停止。健康检查地址为 http://127.0.0.1:3000/health。

也可从 Development/Start-Terminal.cmd 进入项目后执行：

~~~powershell
$env:RELIGHT_SERVER_DATA = 'E:\HKU Lessons\COMP7506 Smartphone apps development\Development\data\cloud-server'
pnpm.cmd server:build
pnpm.cmd server:start
~~~

未配置 Apple audience 时，健康检查仍可使用；真实登录不会成功。这里没有公开的“测试用户登录”后门。

无需安装 MySQL、Docker 或新的 Python。此次服务端采用 Node 内置 SQLite，适合课程演示与一台服务器、一个实例和持久磁盘的部署。手机数据库和服务端数据库是两份独立文件，通过 HTTP 同步，不能直接共享数据库文件。

## 代码入口

| 入口 | 用途 |
| --- | --- |
| server/AppleIdentity.ts | 固定 Apple JWKS、RS256 签名、issuer/audience/nonce/时间校验 |
| server/CloudDatabase.ts | 服务端建表与事务 |
| server/CloudService.ts | 登录会话、文件完整性、不可变历史、版本冲突、幂等回执、社区 |
| server/http.ts / main.ts | 路由、鉴权、请求大小/登录限速、脱敏日志与运行配置 |
| src/features/cloud/models/contracts.ts / validation.ts | 严格的项目传输格式与校验 |
| src/infrastructure/cloud/AccountService.ts | 安全凭据接口、恢复/登录/退出、账号租约与旧请求失效 |
| src/infrastructure/expo/applicationServices.ts | 真正的 Apple / SecureStore 适配与 App 注册 |
| src/infrastructure/storage/schema-v2.json | 保留旧数据的本机升级 |
| src/infrastructure/storage/cloudDocument.ts | 同一事务冻结项目和依赖信息 |
| src/infrastructure/storage/SqlSyncQueue.ts | FIFO、租约、固定请求、失败重试、逐操作确认 |
| src/infrastructure/cloud/CloudSyncService.ts | 文件上传、提交、下载和冲突解决编排 |
| src/infrastructure/cloud/CloudCommunityRepository.ts | 社区读取、个人导入和发布分开处理 |
| src/features/cloud/CloudPanel.tsx | 简单联调界面 |
| server/deploy/ | 容器、持久卷和可选 Caddy HTTPS 配置 |

## 账号和凭据

~~~mermaid
flowchart LR
  G[未登录本机工作区] --> L[Apple 登录]
  L --> V[后端校验签名与一次性 nonce]
  V --> A[独立账号工作区]
  A --> K[SecureStore 保存会话凭据]
  A --> O[退出或服务端拒绝凭据]
  O --> G
~~~

- 未登录资料与账号资料不自动合并。退出后回到原来的本机工作区；重新登录同一账号会打开同一账号资料库。
- 每个账号使用 account-<userId> 工作区。账号 ID 是后端生成的 UUID，不采用客户端自报账号或 Apple 邮箱作为授权依据。
- 手机 token 只进入 SecureStore，使用 WHEN_UNLOCKED_THIS_DEVICE_ONLY，不进入项目、模板、View 状态或 SQLite 业务记录。服务端 sessions 只存 token 的 SHA-256。
- 服务器使用一次性 challenge / nonce；Apple 的 state 也在客户端对应验证。JWT 验证不是仅解码 payload。
- 未过期的安全凭据可以在断网时恢复本机账号资料；服务器 401 会使账号退出并取消旧请求。到期需重新登录，没有伪造离线服务器授权。
- 退出立即失效本机会话，再清除安全存储；服务器撤销为网络可达时尽力完成。断网退出不保证远端 token 已撤销，但本机凭据删除和请求隔离仍生效。
- 账号切换会关闭旧编辑器、清除旧界面资料、终止旧账号请求。即使底层网络迟到，客户端也拒绝将回执写入新账号。
- 崩溃/被取消的同步租约最多保留 120 秒，过期后相同操作可被重新领取。不能通过切换账号把旧操作带入新账号。
- 损坏凭据会清除；安全存储读取失败则显示错误并回到本机工作区，不把未知凭据当成有效登录。

真实 Apple 登录的开发者配置尚未完成；本机测试的 Apple UI/交换用明确标注的测试替身，另用本机生成的 RSA 密钥验证真实签名逻辑。生产服务未注册测试身份验证器。

## 同步保存和确认

~~~mermaid
flowchart TD
  S[本机保存] --> T[SQLite 同事务：版本 / head / 固定 outbox]
  T --> F[验证并上传所有依赖文件]
  F --> P[提交固定 opId / baseRemoteVersion / 项目内容]
  P --> C{远端版本匹配?}
  C -->|是| R[原子保存远端版本与操作回执]
  R --> A[按 opId / projectId / targetRevisionId 确认]
  C -->|否| X[保留本机历史，记录冲突]
  X --> M[下载远端并合并双方不可变历史]
  M --> N[选择当前效果，创建新的待同步操作]
~~~

一个操作包含当时的项目名称、head、完整版本、地图/模板来源和素材元数据。后续编辑不会改变旧操作的载荷。所有文件地址留在本机定位层，上传的是业务 ID、元数据和实际字节；项目载荷没有临时 URI、绝对路径、token 或签名 URL。

按项目严格处理前驱操作。第一次领取时固定 baseRemoteVersion 和请求，后续失败重试不更换 body/opId。服务器已经提交而回执丢失时，重复提交返回原来的持久回执，不再次创建远端版本。

项目里的 remote_version / remote_head_revision_id 记录云端确认位置。旧回执只能确认旧操作，不能把新的本机 head 标为同步完成；重复/乱序回执不会倒退确认指针。界面分别显示“本机已保存，待同步”“云端已确认”“失败”“冲突”。

重试默认指数退避，最长约 256 秒；界面“立即同步 / 重试”可提前重试 failed，仍尊重正在执行的租约。一次调用最多处理 100 个操作，剩余可继续调用；失败项目不跳过前驱，冲突须明确解决。

较早批次产生、从未上传的旧队列，在升级后的第一次领取时冻结对应 target 版本和当前可恢复元数据。历史名称无法从旧 schema 还原，尚无已发远端请求需要沿用。新队列在入队时就固定内容。

## 冲突处理

CloudSyncService.resolve(conflict, 'local' | 'remote') 先拉取最新远端，校验并下载缺少的文件，然后在一个本机事务内：

1. 保留原本机不可变版本和远端不可变版本。
2. 选择本机或远端的当前 head/名称/删除状态。
3. 记录已读取的远端版本。
4. 创建新操作；旧冲突及后续未确认操作标记 supersededByOpId，保留审计记录。
5. 让新的结果等待同步；resolve 本身不会谎报服务器已确认。

如果下载期间本机又被编辑，expectedHead 检查失败并回滚。另一设备又抢先提交时，新操作会再次冲突，不强行覆盖服务器历史。

服务器拒绝用不同 body 重用同一 opId，也拒绝改写或遗漏已存在的历史记录。无论选择哪一方，另一方版本仍可查看并恢复；恢复效果仍遵守原来的“重新捕获、保存新版本”流程。

## 文件和跨设备恢复边界

- 服务端文件不放在公开静态目录；登记、上传、下载都检查当前账号，按 assetId 读取，不接受客户端指定磁盘路径。
- 上传流式计算 SHA-256/字节数，匹配后才登记 ready；项目提交必须引用已完整上传的本账号文件。已存在文件在复用前重新核验。
- 下载后重新检查真实文件哈希/大小，正确后才在本机事务登记。下载完成但 SQL 未提交时，后续可安全复用相同文件，不覆盖不同内容。
- 当前单文件上限 64 MiB、JSON 请求上限 8 MiB；单项目载荷最多 1000 个版本/地图/模板引用和 3000 个素材，超出明确失败，不截断。长视频和大规模历史分页传输还需后续扩展。
- 项目备份携带该项目的完整不可变历史，简单可靠，代价是队列/请求会随历史增长；这是当前课程版本的取舍。
- 图片和业务资料可以从服务端下载并登记本机。
- **AR 世界地图的跨设备“导入原生存档目录”适配尚未提供。** 后端已保存/下载原始地图字节与引用，但 ProjectEditorSession 当前仍依赖原生 archiveReader。新设备尝试打开缺少原生存档的地图会明确失败，不能据此声称已完成 AR 跨设备恢复。需要原生负责人补导入接口并真机联调；同机已有原生存档仍沿用原恢复流程。
- 第三批空间转换算法仍未交付；本批没有替代该算法。

## 社区模板

社区读取要求登录。公开版本只接受严格 PresetRevisionDTO；原图、现场地图、路径与其他多余字段会被拒绝。发布时服务器分配新的公开 presetId / presetRevisionId，避免把私人库 ID 作为公共对象。

同一作者、同一私人版本重复发布返回相同 publicationId；版本内容不能被改写。修改内容应先保存新的私人模板版本，再发布。

社区 fetch 只读取，import 再分配个人库 ID；这两个动作均不应用现场。应用仍需第三批的 resolve + 显式参考，再由原生确认并正式保存项目。

## 配置和部署

HTTP 参数/返回值与错误见 [API 文档](../api/cloud-v1.md)，服务器启动与部署步骤见 [server/README.md](../../server/README.md)。

用户当前没有云服务器、域名或完成 Apple 登录配置，因此没有进行外部部署。本机程序和测试不需要这些账号。

iPhone 接入前：

1. 团队在 Apple Developer/Xcode 为真实 Bundle ID 启用 Sign in with Apple，更新签名与描述文件。
2. 服务器 APPLE_AUDIENCE 与该 Bundle ID 一致；项目当前值为 com.easonruan.relightapp，以团队最终配置为准。
3. App 配置 EXPO_PUBLIC_API_URL，只写服务 origin。未配置时保留本机模式。真机的 127.0.0.1 指 iPhone 自己；局域网联调需 Windows LAN 地址和实际可访问的端口。
4. Mac 运行 pnpm pods:cloud，审阅并提交实际生成的 ios/Podfile.lock，再构建新的开发版本。旧开发构建仅刷新 JS 不含新增原生模块。
5. 当前分支仅放宽四个明确固定的新增 Pod，旧依赖图/校验仍维持严格检查。Windows 未运行 Ruby/Pods，也未手工伪造锁文件。
6. 正式外网使用 HTTPS；开发构建仅允许本机/私有 LAN 的 HTTP。当前未更改 Windows 防火墙或开放公网端口。

容器配置是单实例加持久卷，不是多副本数据库集群。服务器 DB、对象目录必须作为一组备份；停止写入后复制整个数据目录可获得一致备份。恢复时使用新目录验证，不能覆盖运行中的文件。更完整的运维交付归第五批。

## 本批验证

~~~powershell
pnpm.cmd typecheck
pnpm.cmd lint
pnpm.cmd server:build
pnpm.cmd server:smoke
pnpm.cmd test:cloud
pnpm.cmd test
pnpm.cmd test:business-schema
pnpm.cmd exec expo export --platform ios --output-dir artifacts/milestone-iv-js
~~~

test:cloud 使用真实 HTTP、磁盘 SQLite、真实文件读写、两个账号/设备、故意丢失回执及失败条件。Apple 交换仅在测试中注入；RSA 验签测试真实执行签名验证，但不声称实际调用了 Apple 登录。

最终数量、打包结果和日志位置在本页最后补充。Windows 未验证：Apple 真账号、iOS Keychain、Ruby/Pods、Swift/Xcode 编译、Docker 构建、Caddy 证书和 iPhone AR 跨设备恢复。

## Windows 最终验证记录

- 类型检查、架构检查、独立服务器编译通过。
- 编译后的真实服务器进程启动成功；/health 返回 ok；未登录项目读取返回 401，检查后自动停止测试进程。
- 17 个测试文件、156 项测试通过，包含前三批回归与第四批的真实 HTTP/文件/数据库检查。
- 第一批数据库设计草案 12 项独立检查通过；此命令不打开用户数据库。
- iOS JavaScript/Hermes 导出通过，744 个模块；这不是 Swift 编译或真机运行。
- git diff --check 通过。
- 日志：Development/.runtime/logs/relight-milestone-iv-check.log。
- 打包产物：仓库 artifacts/milestone-iv-js（Git 忽略）。
- 未运行 Ruby/Pods、Docker 构建/部署、真实 Apple/Keychain 和 iPhone 测试。未启动长期后台服务，未提交/推送代码。

当前界面为基础联调入口，账号面板读取本机项目第一页、远端项目/社区各第一页；服务已提供 cursor，完整列表体验可由前端继续接入。所有项目仍可经现有 ProjectRepository 和分页接口访问。
