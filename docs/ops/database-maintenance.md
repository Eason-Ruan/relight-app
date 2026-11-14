# 云端数据校验 备份与恢复

本工具针对服务端schema=1的cloud.sqlite与objects，手机SQLite不是同一份数据库。数据库引用的对象文件必须一起保存。备份还包括用户资料和会话哈希，按私人数据保护；不提交Git，不公开分享，不把它当成无敏感信息的测试文件。

## 停写与目录锁

先用Ctrl+C或部署平台的停止命令关闭所有API写进程。新版本API和维护工具使用同一个`.relight-data.lock`独占锁，有锁时拒绝开始第二个进程或维护操作。--offline是操作者确认所有写入已停止，不是脚本自动杀服务。

旧版本API可能没有目录锁，因此仍必须人工停写。异常断电或强杀可能留锁；先确认记录PID对应的旧进程确实已结束，保存诊断信息后手动处理。工具不提供force解锁/覆盖选项。

失败或中断的目标目录保留`.relight-incomplete`，API拒绝启动。保留它排查，重新选择一个全新目标重试。不要把标记删掉就视为恢复成功。

## Windows开发环境

打开Development/Start-Terminal.cmd，在仓库中执行。先创建专用备份父目录，然后使用一个不存在的备份子目录：

```powershell
pnpm.cmd server:build
$dataRoot = 'E:\HKU Lessons\COMP7506 Smartphone apps development\Development\data\cloud-server'
$backupRoot = 'E:\HKU Lessons\COMP7506 Smartphone apps development\Development\data\backups'
New-Item -ItemType Directory -Force -Path $backupRoot
$snapshotPath = Join-Path $backupRoot ('cloud-' + (Get-Date -Format 'yyyyMMdd-HHmmss'))
pnpm.cmd server:maintenance check-data --data "$dataRoot" --offline
pnpm.cmd server:maintenance backup --data "$dataRoot" --destination "$snapshotPath" --offline
pnpm.cmd server:maintenance verify --snapshot "$snapshotPath"
```

每条命令退出码必须为0。检查不自动修复记录或删除坏文件。backup使用SQLite备份API产生快照，包含已提交但仍在WAL中的数据；不直接复制一个运行中数据库的主文件。停写后复制所有完成对象，排除未完成的.pending上传，生成manifest.json记录相对文件路径、大小和SHA-256。

verify核对清单完整性/哈希、SQLite integrity_check、foreign_key_check、schema，以及每个ready素材对应的真实文件。它能发现意外损坏，不提供攻击者无法伪造的数字签名；不要把不可信备份的自带哈希当作真实性证明。

## 恢复到新目录

仍在停止服务的状态下：

```powershell
$restorePath = 'E:\HKU Lessons\COMP7506 Smartphone apps development\Development\data\cloud-restored-TEST'
pnpm.cmd server:maintenance restore --snapshot "$snapshotPath" --destination "$restorePath" --offline
pnpm.cmd server:maintenance check-data --data "$restorePath" --offline
$env:RELIGHT_SERVER_DATA = $restorePath
pnpm.cmd server:start
```

目标目录必须不存在，父目录必须已存在；禁止恢复到原目录、备份内部或现有目录。原始数据不被覆盖。启动后检查/health，再用有效身份读取项目和素材；测试完成关闭服务。手工命令设置的数据目录不会自动改变Development/Start-Cloud-Server.cmd的默认路径，切换启动器需明确修改其运行配置。

备份保存已有会话哈希与账号关系，恢复后原有未过期会话可能继续有效。灾难恢复或疑似凭据泄露时是否撤销会话需由运维另行决定，不能把备份恢复等同于退出所有用户。

## 迁移和回退

当前维护工具只支持云schema=1，遇到更新版本拒绝处理。每次改变表结构必须更新服务端迁移、维护兼容范围和迁移测试；先在恢复副本演练。回退程序不能直接读取不兼容的新schema：停止服务后，使用匹配旧版本的备份恢复到新目录，再切换旧程序与数据目录。

维护工具不会迁移手机数据库，不替原生恢复AR定位。验证一次恢复后能取得业务资料，也不等于iPhone已完成重定位。

## 容器操作

先在部署机正常停止api；只运行一个维护进程，使用同一个命名卷/data。将独立备份目录挂载为/backup，再运行镜像中的server/maintenance-main.js。例如从仓库根运行（先设置正确的部署.env）：

```sh
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml stop api
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml run --rm --no-deps -v /secure/relight-backups:/backup api node server/maintenance-main.js backup --data /data --destination /backup/cloud-NEW --offline
docker compose --env-file server/deploy/.env -f server/deploy/compose.yaml run --rm --no-deps -v /secure/relight-backups:/backup api node server/maintenance-main.js verify --snapshot /backup/cloud-NEW
```

先创建/secure/relight-backups并给容器node用户适当权限。以上是部署模板说明，本批未运行Docker。不要运行down -v，也不要用复制单个cloud.sqlite替代完整备份。
