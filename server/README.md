# Relight API

本机启动：双击课程 Development/Start-Cloud-Server.cmd。数据库和对象保存在 Development/data/cloud-server，服务默认 http://127.0.0.1:3000，Ctrl+C 停止。

仓库终端：

~~~powershell
pnpm.cmd server:build
pnpm.cmd server:start
~~~

直接执行命令且未设置 RELIGHT_SERVER_DATA 时，数据默认写入仓库 artifacts/cloud-data（Git 忽略）；课程电脑建议使用启动器以便与编译产物分开。

- GET /health 不需登录。
- Apple 登录需要 APPLE_AUDIENCE；邮箱登录需要 SMTP 和 EMAIL_CODE_SECRET。配置方式见 [邮箱登录接入](../docs/ops/email-auth.md)。
- 复制根目录 .env.example 为 .env 后填开发配置；.env 不提交。服务器启动命令可读取该文件。
- 已以 systemd + Nginx 部署 ECS HTTPS API，见 [最新部署记录](../docs/handoff/2026-11-10-integration-deployment.md)。Docker 为备选模板，未运行；真实 Apple 登录配置尚未完成，线上显式关闭该入口。
- API 与错误：[HTTP API v1](../docs/api/cloud-v1.md)；详细行为：[第四批交接](../docs/business/milestone-iv.md)。

## 环境

使用仓库 .node-version / packageManager 固定的 Node 和 pnpm。服务器编译产物会打包 Nodemailer 运行时，不加载 Expo 或 React Native。

生产应运行单个 API 实例，使用持久磁盘。数据库包含登录会话哈希；对象目录包含用户私人照片/地图，不能映射成公开静态目录。所有读取经 Bearer 权限接口。

## 以后部署到服务器

当前已提供 server/Dockerfile、deploy/compose.yaml、deploy/Caddyfile，作为待真实机器验证的部署模板。不会在用户 Windows 上安装或启动 Docker。

在未来服务器取得仓库后，复制 server/deploy/.env.example 为 server/deploy/.env，填写团队 Apple Bundle ID 与自己的 API 域名。域名 DNS 应指向该服务器；HTTPS profile 使用 80/443。

~~~sh
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml --profile https up -d --build
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml ps
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml logs --tail=100 api
~~~

API 的 3000 端口只发布到服务器 loopback；Caddy 通过容器网络连接。镜像当前使用官方 Node 26 Debian slim 和 Caddy 2 主版本标签；正式发布可由团队审阅并固定镜像 digest。

服务以容器 node 用户运行，数据在 relight-data 命名卷。不能删卷或运行 down -v 来“升级”。更新前停止写入并备份 DB 与 objects，保留旧镜像和备份以便回退。迁移拒绝更新版本的数据库；回退程序不能直接打开不兼容的新 schema。

未来切换 MySQL/PostgreSQL 时应实现服务端存储迁移，不改变手机仍使用 SQLite 的事实。当前没有依赖自动同步两个 SQL 文件。

## 运行配置

| 变量 | 意义 |
| --- | --- |
| HOST | 默认 127.0.0.1；容器内 0.0.0.0 |
| PORT | 默认 3000 |
| RELIGHT_SERVER_DATA | 私人数据库和 objects 的持久目录 |
| APPLE_AUDIENCE | 实际启用 Apple 登录的 iOS Bundle ID |
| APPLE_LOGIN_ENABLED | false 时关闭 Apple 挑战及登录；完成团队配置后再启用 |
| NODE_ENV | production 且启用 Apple 登录时要求 APPLE_AUDIENCE |
| EXPO_PUBLIC_API_URL | 手机端 API origin；不用于服务器权限判断 |

不要把 Apple 私钥、用户 identity token 或服务会话 token 发到聊天或提交 Git。本实现的 identity token 验证使用 Apple 公钥，不需要在项目中放 Apple 私钥。

日志仅记录 requestId、method、status，不记录 Authorization、Apple token、上传内容或项目 body。网络失败时手机保留 outbox；客户端错误中的状态码/服务错误码可用于对应请求排查。

## 自检

~~~sh
pnpm typecheck
pnpm server:build
pnpm server:smoke
pnpm test:cloud
~~~

smoke 启动编译后的真实进程，检查健康和 401，随后停止并清理独立临时数据库。完整测试不会打开用户原有云数据库。

参考：[Node SQLite 文档](https://nodejs.org/api/sqlite.html)、[官方 Node 容器](https://github.com/nodejs/docker-node)、[Expo Apple Authentication](https://docs.expo.dev/versions/latest/sdk/apple-authentication/)、[Expo SecureStore](https://docs.expo.dev/versions/latest/sdk/securestore/)。

## 第五批维护与交接

编译后运行pnpm server:maintenance --help，使用check-data、backup、verify、restore。先停止所有写进程；服务和维护操作共用数据目录锁。恢复只写新目录，不覆盖现有数据；未完成目录拒绝启动。

详见[数据库维护](../docs/ops/database-maintenance.md)、[部署与回退](../docs/ops/deployment.md)、[接口调试](../docs/ops/api-debugging.md)和[成员接入](../docs/handoff/README.md)。日志新增durationMs与失败code，继续仅记录脱敏字段。
