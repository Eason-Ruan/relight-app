# API与同步调试

## 可复现入口

```powershell
pnpm.cmd example:api
pnpm.cmd test:cloud
pnpm.cmd test:maintenance
pnpm.cmd server:build
pnpm.cmd server:smoke
```

example:api回放docs/api/examples/cloud-v1-cases.json，每项包含请求和预期结果；HTTP/数据库/文件都真实执行，Apple身份仅在测试进程注入。它不会启用正在运行服务的测试后门，也不会读取用户已有数据。

test:cloud覆盖断网、回执丢失、固定opId重试、双设备冲突、账号切换、下载中断等。test:maintenance覆盖真实数据备份恢复、WAL、损坏与不覆盖约束。server:smoke启动编译产物并检查健康、鉴权与目录锁，随后停止隔离子进程。

## 记录一次失败

记录时间、App/HTTP协议版本、操作种类、稳定业务错误码、requestId和相关opId。必要时记录匿名化projectId/版本编号。不要记录Authorization、Apple identityToken、会话token、完整项目内容、素材字节或本机私人路径。

服务端JSON日志含requestId、method、status、durationMs及失败code；响应头X-Request-Id和错误body的requestId一致。用该编号定位服务端日志。opId用于关联同步操作，服务器默认不打印完整请求body；需要时在本机安全调试上下文核对，勿开启全部请求记录。

## 常见情况

| 现象 | 先检查什么 | 预期处理 |
|---|---|---|
| /health可达但项目401 | 没有/过期/撤销会话 | 重新登录；健康不代表身份有效 |
| 另一账号读到404 | token对应账号、项目/素材归属 | 404保护存在性；不改成允许跨账号 |
| 提交400 INVALID_INPUT | 字段、workspace、版本、私密字段、opId是否改body | 修正新请求；已发送操作不能改载荷重试 |
| 未上传依赖404或400 | Asset是否登记且ready、顺序是否正确 | 先完成依赖，再提交固定请求 |
| 409 ASSET_UNAVAILABLE | 文件缺失、hash、大小 | 停写后check-data；不直接把ready改为1 |
| HTTP 200 status=conflict | baseRemoteVersion与远端版本 | 作为业务冲突处理，下载并保留历史后使用新操作 |
| 提交已成功但回执丢失 | 相同opId/请求是否仍保留 | 相同请求重试取原回执，不分配新opId冒充第一次 |
| 账号切换时迟到结果 | 请求租约和当前workspace | 旧结果不得写入新账号 |
| 模板missingReference | 主体/尺度/朝向参考 | 前端补参考；不是网络重试问题 |
| AR文件可下载但打不开 | 原生存档导入、设备能力、重定位 | 找原生负责人；下载成功不能宣称空间已恢复 |
| 500 STORAGE_FAILURE | 权限、磁盘、数据库完整性、请求编号 | 日志定位；保留旧head/outbox，不回显原始SQL |

本地版本冲突expectedHead与远端冲突baseRemoteVersion分别管理。遇到错误时不要清空数据库、删除队列或覆盖旧历史来“解决”。
