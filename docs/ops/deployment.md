# API部署与回退

2026-11-10 已使用 systemd + Nginx 部署 ECS，实际目录、验证和回退说明见 [最新部署记录](../handoff/2026-11-10-integration-deployment.md)。下文保留早期本机与备选 Docker/Caddy 流程。沿用第四批Node内置SQLite、单API实例、持久磁盘和可选Caddy HTTPS方案，不新增云平台或账号依赖。

## 本机启动与检查

使用仓库.node-version与packageManager固定版本。Windows双击Development/Start-Terminal.cmd后：

```powershell
pnpm.cmd check:handoff
pnpm.cmd server:build
$env:RELIGHT_SERVER_DATA = 'E:\HKU Lessons\COMP7506 Smartphone apps development\Development\data\cloud-server'
pnpm.cmd server:start
```

也可使用Development/Start-Cloud-Server.cmd。未设置HOST/PORT时默认127.0.0.1:3000，前台终端维持运行，Ctrl+C正常关闭。启动后GET /health预期200；未登录GET /v1/projects预期401。新API持有数据目录独占锁，同一目录不运行第二实例。

## 配置项

| 配置 | 作用与边界 |
|---|---|
| RELIGHT_SERVER_DATA | cloud.sqlite及objects的持久目录，独立于编译产物 |
| HOST / PORT | 监听地址和端口；本机默认loopback，容器内部0.0.0.0 |
| APPLE_AUDIENCE | 团队实际启用Apple登录的Bundle ID；production启动时必填 |
| NODE_ENV | 正式服务为production；不能通过test值启用生产测试登录，本项目没有此入口 |
| EXPO_PUBLIC_API_URL | App访问的服务origin，不带/v1，不包含凭据；修改后需更新App配置/打包 |

复制.env.example到本机.env再填配置；不要把token或真实凭据放入提交。iPhone上的127.0.0.1是手机本身；Windows局域网联调使用Windows实际LAN地址和可达端口。防火墙/公网开放由部署者按实际环境处理，本批不自动更改。

## 单实例容器部署模板

server/Dockerfile编译独立服务器；server/deploy/compose.yaml将/data挂在命名卷，API端口只发布至宿主loopback；HTTPS profile通过Caddy代理。需先准备真实域名、DNS、Apple配置、持久盘权限与备份位置。

```sh
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml --profile https up -d --build
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml ps
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml logs --tail=100 api
```

部署验收：外部HTTPS /health可达；未认证项目接口401；真实Apple登录后可读写所属工作区；另一账号不可读取私人项目/素材；重启后数据仍在。健康检查仅证明HTTP与数据库基础可达，不证明Apple配置、所有资产或AR恢复正确。

## 升级与回退顺序

1. 记录待发布代码版本、镜像标识、四种独立协议/数据库版本和配置来源。
2. 正常停止所有API写入。按数据库维护文档备份DB和对象，运行verify；保留旧程序/镜像。
3. 在新恢复目录或部署副本验证迁移、读取和同步行为，再切换正式服务。
4. 部署失败时正常停止新服务。若schema兼容，可切回旧程序；不兼容时必须把匹配旧schema的备份恢复到新目录，再切换配置。
5. 重新做健康、权限、资料读取和同步确认。不要只看进程存在。

不要删除命名卷或覆盖运行中的数据库。具体云平台的权限、域名证书和灾难恢复演练需在真实服务器完成。

## 故障定位

- 无法启动：确认Node版本、production的APPLE_AUDIENCE、端口占用、目录权限和锁文件。
- 锁未释放：先确认旧进程和容器已经结束；不得直接删除活跃进程的锁。
- 服务能启动但登录失败：检查真实Bundle ID、Apple能力、时间和Apple公钥网络；没有配置时只有健康检查可用。
- 数据不见：核对实际RELIGHT_SERVER_DATA，启动器默认目录与手工环境变量可能不同。
- 详细请求排查与脱敏方法见[接口调试](api-debugging.md)。
