# 2026-11-10 前后端对接与 ECS 部署交接

## 当前可用状态

云端地址为 https://8.138.39.187 ，健康检查为 https://8.138.39.187/health 。
已部署真实 API、SQLite、私有文件目录、HTTPS、开机启动、日志、每日备份和自动续证。
Apple 开发者配置尚未提供，因此线上明确设置 APPLE_LOGIN_ENABLED=false。不会把体验账号或 Google 页面登录当作云端身份。

前端采用 GitHub frontend-rn 分支 413176cc522b92688be17262a6f84cef85ed4a52，再做必要的数据接线。
main 分支仍为 da45d1a270d668cc3733afffb62d593558db7c45。
11 月 10 日适配部署操作前后，原生模块目录 40 个文件 SHA256 一致；这不表示相对 main 零差异，此前已有后端地图读取桥接，见本次提交说明。Google 登录实现与 GitHub 前端一致。
后端交付分支为 codex/backend-development，发布范围见 [后端提交说明](2026-11-10-backend-submission.md)。LightStudioRN 的本机接线改动不包含在此次提交中；下文涉及前端页面的是本机集成记录，不能据此认为远端前端已具备这些改动。旧的 LightStudio开发.zip 是较早版本。

## 要继续开发的两个目录

- 前端 E:/HKU Lessons/COMP7506 Smartphone apps development/LightStudioRN
- 后端 E:/HKU Lessons/COMP7506 Smartphone apps development/Development/code/relight-app

Development/code/LightStudioRN-github-20261110 是未修改的 GitHub 对照副本。
不要把该副本的仓库根目录误当作完整业务后端。

```mermaid
flowchart TD
  UI[LightStudioRN 前端页面] --> Mobile[relight-app 手机内业务服务]
  Mobile --> DB[手机 SQLite v4]
  Mobile --> Files[手机原图与原生地图文件]
  UI --> Native[原有 Swift / ARKit / Core ML / Metal]
  Mobile --> Auth[统一 Apple 会话与账号工作区]
  Auth --> HTTPS[HTTPS 8.138.39.187]
  HTTPS --> API[ECS Node API]
  API --> CloudDB[云端 SQLite v2]
  API --> Objects[云端私有素材文件]
  API --> Library[个人资料库备份与社区模板]
```

## 本次完成的代码

| 范围 | 已完成 |
| --- | --- |
| 最新前端适配 | @relight/mobile 与独立 @relight/cloud 入口、Metro/TypeScript/Expo 原生模块路径、编辑器导出回调 |
| 照片项目 | 原图持久保存、完整版本保存与重开、expectedHead 冲突保护、照片项目原子复制 |
| 照片参数 | 显式保存灯类型、面光源尺寸和柔和度，UI sRGB 转线性 RGB，兼容旧版颜色记录 |
| 图片灯光组 | AsyncStorage 旧数据迁入 SQLite、个人库展示、保存与按归一化图片坐标复用 |
| 收藏 | 工作区隔离的 SQLite 保存，旧 AsyncStorage 收藏首次迁入 |
| 统一身份 | 前端使用后端 AccountService，安全凭据、登录恢复、退出撤销、账号切换取消旧请求 |
| 本机到账号 | 用户显式选择图片项目，复制原图与最近保存版本，原项目及其历史保持原样 |
| 项目云备份 | 素材先上传、持久队列、opId 重试、回执校验、远端版本冲突与双方历史保留、下载 |
| 个人资料库 | 收藏、图片灯光组、所有未删除空间模板及其完整版本历史的云端快照备份 |
| 资料库恢复 | 恢复为新的个人条目，保留现有数据，重映射收藏编号，重复导入同一备份不会重复创建 |
| 云运维 | 非 root 服务账号、HTTPS、systemd、日志、升级前备份、定时备份、校验恢复与证书续期 |

“项目云备份”和“个人资料库备份”是两个明确动作。
项目的灯光版本进入持久同步队列，点击“立即同步 / 重试”处理。
个人资料库点击“备份当前个人资料库”生成不可变快照，相同内容重传返回同一备份。它不是自动双向实时同步。

## 前端需要知道的字段与语义

保存图片参数请调用 photoLightsToSnapshot；从版本读取请调用 photoLightsFromSnapshot。
不要再根据 lightId 猜测灯类型，也不要把 UI HEX 的数值直接标成线性 RGB。

```ts
photoAppearance?: {
  kind: 'area' | 'point' | 'spot';
  areaSize?: number; // 0..1，图片布局编辑参数
  softness?: number; // 0..1，图片布局编辑参数
}
```

这些字段只用于 imageUV。它们目前是布光规划参数，不代表原生渲染器已实现面光源或聚光灯。
旧版本没有 photoAppearance 时仍可读取。旧前端用 linear-srgb-v1 保存的显示颜色按旧值回显。
新增保存使用 srgb-ui-to-linear-v1。新客户端和本次服务器应一起使用，旧服务器会拒绝未知字段。

PhotoPlanService 负责 apply、save、copySavedImageTo。
图片布局复用保持 u/v 相对图片的位置，不进行真实三维空间转换。
复制图片项目只复制最近保存的效果作为新项目初始版本，原项目完整历史保持不变。

本机工作区与账号工作区分开。登录后看不到本机项目时，进入“账号与云备份”选择“查看可导入的本机图片项目”。
导入后的项目默认仍仅本机保存，用户再显式启用该项目云备份。
当前未提供 AR 项目跨账号复制或云端地图导入原生 Runtime 的能力。

## 数据库版本

手机数据库当前 user_version=4，共 11 张业务表。迁移顺序为 v1 → v2 → v3 → v4。

| 表 | 用途 |
| --- | --- |
| workspaces | 本机/账号资料隔离 |
| assets | 素材信息与本机持久文件定位 |
| projects | 项目名称、源图、当前版本、同步模式 |
| lighting_revisions | 不可变完整灯光版本 |
| ar_maps | 项目对应的原生地图资料 |
| presets | 空间模板名称与当前模板版本 |
| preset_revisions | 不可变 LightIntent 历史 |
| sync_operations | 项目上传队列、回执、重试与冲突 |
| photo_light_groups | 图片坐标灯光组，包含显式灯类型和参数 |
| workspace_preferences | 每个工作区的收藏列表 |
| library_restores | 已恢复的云资料库快照，防止重复导入 |

云端 user_version=2，共 9 张表，原有 8 张表保留，新增 library_backups。
新表包含 backup_id、user_id、fingerprint、document_json、created_at。
备份按账号隔离，相同账号的相同内容去重。
单素材上限 64 MiB；单资料库快照上限 1 MiB；每账号最多 100 个不同资料库快照。
此前导出的数据库结构 Excel 仍是旧版本，需要以当前迁移代码和本说明为准。

## 新增 HTTP 接口

所有业务接口均须由服务端验证的 Bearer token，health/config 除外。

| 方法与路径 | 含义 |
| --- | --- |
| GET /health | 数据库可读的健康检查 |
| GET /v1/config | API 版本、Apple 是否启用、素材限制 |
| POST /v1/library | 备份 LibrarySnapshot，相同内容幂等 |
| GET /v1/library | 当前账号的资料库备份列表 |
| GET /v1/library/:backupId | 读取该账号的指定快照 |

LibrarySnapshot 包含 schemaVersion、workspaceId、favorites、photoGroups、presets。
presets 的每项包含 presetId、name、headPresetRevisionId、revisions。
请求拒绝额外的地图、路径、凭据字段。库备份不包含原图或私人现场地图；这些素材属于项目备份。

原有 /v1/auth/challenge、/v1/auth/apple、/v1/me、/v1/session、/v1/assets、
/v1/projects、/v1/sync/operations、/v1/community 接口继续保留，详见 docs/api/cloud-v1.md。
Apple 关闭时登录挑战返回 503 / UNSUPPORTED_CAPABILITY，未登录读取业务数据返回 401。
线上没有测试账号入口，也没有绕过 Apple 验证的接口。

## ECS 部署记录

| 项目 | 当前值 |
| --- | --- |
| 主机 | 8.138.39.187 / Ubuntu 26.04.1 |
| 正式地址 | https://8.138.39.187 |
| 当前发布 | /opt/relight/releases/20261110-1150 |
| 发布入口 | /opt/relight/current |
| Node | /opt/relight/runtime/node-v26.11.1-linux-x64/bin/node |
| 服务 | relight-api.service，以 relight 用户运行 |
| 配置 | /etc/relight/api.env |
| 云数据库 | /var/lib/relight/cloud.sqlite |
| 素材 | /var/lib/relight/objects |
| 备份 | /var/backups/relight |
| API 监听 | 127.0.0.1:3000，由 Nginx 通过 443 转发 |
| 定时任务 | relight-backup.timer、relight-cert-renew.timer |

服务器只放云服务编译产物，没有上传 iOS 算法、模型权重或 SSH 私钥。
证书是 Let's Encrypt IP 短期证书。首次有效期至 2026-11-17 02:37:15（北京时间）。
已配置每日两次续期检查，已通过测试续期和 Nginx 重载。
请保留 80/443 可达，80 用于证书验证，其余请求跳转 HTTPS。
依据官方说明 https://letsencrypt.org/2026/03/11/shorter-certs-certbot.html 。

每日约北京时间 04:15 执行离线一致性备份，会短暂停止 API 并在结束后启动、检查就绪。
备份保存在本台 ECS，尚未建立另一台机器或对象存储的异地副本。备份未自动清理，后续需按实际数据量安排保留周期。
阿里云原有管理服务未改动。

```bash
systemctl status relight-api --no-pager
journalctl -u relight-api -n 100 --no-pager
systemctl list-timers relight-backup.timer relight-cert-renew.timer
curl -fsS https://8.138.39.187/health
curl -fsS https://8.138.39.187/v1/config
/usr/local/sbin/relight-backup
```

本次真实备份 /var/backups/relight/20261110T034930Z 已恢复到独立目录
/var/backups/relight/restore-drill-20261110-1154，并通过 check-data。
这次线上库尚无用户素材；另在 ECS 临时库验证了含文件、版本、回执、资料库的完整链路和恢复。

升级脚本在 server/deploy/install-release.sh。发布前上传构建并校验 SHA256，运行隔离验证。
跨数据库版本回退必须恢复升级前数据快照，不能仅切回旧代码。
本次 v1 升级前快照为 /var/backups/relight/20261110T034928Z。
恢复工具拒绝覆盖已有目录，详细维护步骤见 docs/ops/database-maintenance.md。
证书续期脚本和 systemd/Nginx 配置都在 server/deploy/。

## 在 Mac 上继续测试

使用最新两个源码目录，跳过 Windows node_modules、缓存、.runtime、artifacts、旧 dist 和旧压缩包。
不得将服务器私钥放入前端或后端代码包。

```text
LightStudio开发/
├── LightStudioRN/
└── relight-app/
```

准备项目锁定的 Node 26.11.1 和 pnpm 11.25.0，再执行以下命令。

```bash
cd relight-app
pnpm install --frozen-lockfile
pnpm models:fetch
cd ../LightStudioRN
npm ci
node scripts/link-relight.cjs ../relight-app
npm run check:local
npx expo prebuild --platform ios --no-install
```

模型下载沿用算法同学的固定 Release 校验流程，私有 Release 需要已登录且有仓库权限的 gh。
随后按 Mac 现有 CocoaPods/Bundler 环境在 LightStudioRN/ios 安装 Pods，打开前端生成的 .xcworkspace。
不能打开后端旧 App 的 workspace 来验证此前端集成。
不要用 --clean 覆盖同学已有的原生签名或配置。

前端 .env.local 写入以下公开地址。文件被 Git 忽略，换电脑需要复制或重建。

```dotenv
EXPO_PUBLIC_API_URL=https://8.138.39.187
```

```bash
npx expo start --dev-client --max-workers 1
```

本项目需要 development build。iOS 模拟器可验证图片导入、参数保存、关闭重开、模板与收藏；
AR 相机、真实重定位和 Apple 登录必须进一步在合适的真机/签名配置中验证。

先测以下流程。

1. 本机入口 → 导入图片 → 添加不同类型灯 → 调整参数 → 保存 → 杀掉 App 重开。
2. 检查灯类型、尺寸、柔和度、颜色和相对位置恢复一致。
3. 保存图片灯光组 → 从个人方案选择 → 新图片复用 → 修改后另存版本。
4. 复制图片项目、历史版本恢复、收藏重开、JSON 灯光信息导出。
5. 完成 Apple 配置后，登录 → 显式导入本机图片项目 → 启用云备份 → 同步。
6. 第二台设备同账号下载项目，验证原图校验、完整版本、冲突处理。
7. 资料库快照备份与导入，确认收藏重映射、版本历史保留和重复导入去重。

## Apple 仍需要的真实配置

当前前端 Bundle ID 是 com.zhangyankai.lightstudio.rn。
需由有 Apple Developer 权限的同学为实际 Bundle ID 启用 Sign in with Apple，更新签名配置并构建安装。
确认实际 Bundle ID 后，让 /etc/relight/api.env 的 APPLE_AUDIENCE 与其一致，设置 APPLE_LOGIN_ENABLED=true，
重启 relight-api，再执行真实 Apple 登录和退出验证。不要用未经确认的其他 Bundle ID。

## 验证结果与能力边界

- 后端 22 个测试文件、191 项测试通过。
- 后端类型检查、架构检查、服务器编译及 7 项交付检查通过。
- 前端 TypeScript、Lint、10 项现有登录协议测试通过。
- 最新前端 iOS JavaScript/Hermes 构建通过，共 1776 个模块。
- 本机和 ECS 的独立端到端脚本通过。使用临时生成 RSA 身份，只测试协议与验签，不等同真实 Apple 授权。
- 外部 HTTPS 健康检查 200、配置 200、未登录业务请求 401。
- 正式服务重启、实际数据库备份恢复、证书续期演练通过。
- 11 月 10 日适配部署操作未再修改原生模块；此前地图读取桥接待 Mac 验证。Google 登录文件与 GitHub 一致。

后端交付报告在 artifacts/verification/2026-11-10T03-50-49-551Z-41608/report.json。

仍依赖团队或环境的部分包括 Apple 真机授权、Mac Pods/Xcode 编译、模型文件准备、真机 AR 重定位、
真实空间 extract/resolve、照片/视频重打光成片导出、AR 地图跨设备原生导入。
当前原生能力仍为 AR 单灯，未提供图片模式、多灯及朝向支持；本次没有扩写算法来伪造完成。
社区模板 API 与页面支持检索、导入和发布个人空间模板。发布前有明确确认，只发布灯光意图，不发布原图或地图。
图片导出界面的最终成片按钮也仍依赖算法的真实导出接口，现可导出已保存灯光 JSON。

Windows 的 DotSlash 缓存现也改到 E 盘 .runtime/dotslash-cache。Metro 构建使用单 worker，
避免此前遇到的并发内存不足；本次自动下载遗留的 C 盘临时 DevTools 文件已清理。
