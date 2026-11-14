# 第五批 交付接入 运维工具与回归验证

日期：2026-11-05。继续现有codex/backend-development分支的前四批代码；本批对应B26及各业务的交付验证，不更改团队的空间算法分工。

## 交付内容

- 新增服务端离线数据工具：check-data、backup、verify、restore。SQLite备份与完成对象文件成套保存；清单大小/SHA-256、数据库完整性/引用和ready文件核验；恢复只写新目录。
- API与维护工具使用同一数据目录独占锁；不抢锁、不覆盖已有恢复目录；中断数据目录保留未完成标记，服务拒绝启动。
- 新增文档JSON请求集及自动回放，覆盖正常、重复、冲突、非法输入、依赖缺失、上传下载和跨账号权限。
- 请求日志补充稳定错误码与耗时，用requestId对应响应；不记录凭据、请求body或素材。
- 新增check:handoff统一验证入口，逐项保存日志/JSON报告，失败立即停止；可选iOS JS导出。
- 新增数据服务导入/调用说明、部署回退、数据库维护、接口调试和任务验收矩阵；更新根README的实现状态。

## 使用

```powershell
pnpm.cmd example:api
pnpm.cmd test:maintenance
pnpm.cmd check:handoff --ios-export
pnpm.cmd server:maintenance --help
```

maintenance需要先server:build。真实数据操作前停写；命令只在指定目录操作，不自动打开Development/data/cloud-server。测试使用自己创建的临时目录，并在结束清理；本批验证不维护用户真实数据库。

资料入口：[数据服务交接](../handoff/README.md)、[验收矩阵](../handoff/acceptance.md)、[部署](../ops/deployment.md)、[维护](../ops/database-maintenance.md)、[调试](../ops/api-debugging.md)。

## Windows最终验证记录

- 2026-11-05使用仓库固定Node 26.11.1运行check:handoff --ios-export，7个检查步骤均通过。
- 类型检查、架构检查、独立服务器编译通过。
- 19个测试文件、180项测试通过。其中新增11项维护工具测试与13项API请求样例测试，既有前三/四批回归同时通过。
- 数据库设计草案12项检查通过；本批没有打开或维护用户真实数据库。
- 编译后API健康200、未登录访问401、第二进程目录锁拒绝、维护CLI help和offline确认检查通过。
- iOS JavaScript/Hermes导出成功，744模块；不代表Swift编译或iPhone运行。
- git diff --check通过；只出现仓库已有的Windows换行转换提示。
- 报告：[本次check:handoff报告](../../artifacts/verification/2026-11-05T03-45-09-132Z-13908/report.json)，逐项日志位于同目录；artifacts由Git忽略。
- 未执行真实Apple/Keychain、Pods/Swift/Xcode、iPhone AR、Docker构建/HTTPS或外部部署。未启动长期后台服务，未提交/推送代码。

## 保留的边界

未部署外部服务，未配置真实Apple账号，未在Windows运行Pods/Swift；真实空间转换和跨设备AR地图导入仍待对应负责人。未提交或推送代码。
