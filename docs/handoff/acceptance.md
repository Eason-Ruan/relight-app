# 数据服务验收矩阵

本矩阵覆盖用户后端任务，编号沿用B01–B26。自动检查覆盖哪些行为，以具体测试为准；没有把Windows通过项写成iPhone或生产部署通过。

| 任务 | 自动验证入口 | 主要检查 | 仍需外部验收 |
|---|---|---|---|
| B01 | src/core/models/validation.test.ts | 格式、坐标、颜色、版本和错误 | 与实际原生返回格式对齐 |
| B02–B09 | LocalStore.test.ts、ProjectListViewModel.test.ts、durableExample.test.ts | 项目生命周期、历史、事务、expectedHead、通知与重开 | iPhone列表/编辑器真实操作 |
| B10/B11 | SqlPresetRepository.test.ts、ValidatedLightTranslation.test.ts、presetExample.test.ts | 不可变模板、导入、缺参考、转换接入、失败不改项目 | 真实转换算法与场景参考 |
| B12–B16 | LocalStore.test.ts、NativeSnapshotAdapter.test.ts、数据库草案检查 | 持久文件、索引、地图引用、失败保留旧数据 | 真机地图归档与原生文件权限 |
| B17 | NativeSnapshotAdapter.test.ts、ProjectEditorSession.test.ts、EditorViewModel.test.ts | 实际快照版本交接、错误与保存时机 | Swift/AR真实捕获与重定位 |
| B18/B19 | CloudIntegration.test.ts、AppleIdentity.test.ts | 真实验签逻辑、账号隔离、旧请求、安全凭据接口 | Apple真登录/Keychain/撤销 |
| B20/B21 | CloudIntegration.test.ts、ApiExamples.test.ts、server:smoke | HTTP、权限、文件完整性、编译进程和目录锁 | Docker/HTTPS、局域网和生产配置 |
| B22–B24 | CloudIntegration.test.ts、CloudMigration.test.ts | 队列持久化、失回执重试、冲突与双历史、乱序确认 | 真机弱网/进程重启与体验 |
| B25 | CloudIntegration.test.ts | 搜索、读取、个人导入、发布，不含私人地图 | 社区界面与真实账号 |
| B26 | server/maintenance.test.ts、check:handoff | 备份恢复、清单校验、故障拒绝、统一报告 | 真实生产恢复演练 |

测试文件简写以src/内实际同名文件为准。check:handoff全量执行JS/TS测试，--ios-export另验证JavaScript导出。未执行项在报告notVerified中列出。

## 手工演示顺序

1. Windows独立样例：example:local真实磁盘保存重开；example:presets说明转换替身边界；example:api回放正常与失败请求。
2. 备份演练：用隔离测试数据停止服务后备份、verify、恢复到新目录，再启动读取。不要首次演练就覆盖真实目录。
3. Mac原生：按固定Pods配置重建；确认新增原生模块存在，不能只刷新JS。
4. iPhone：创建/保存/重开、历史恢复、图片持久读取、AR归档与重定位、前后台资源收尾。
5. 身份与同步：真实Apple登录、两账号切换、断网保存再联网、另一设备并发修改；确认冲突两侧历史可恢复。
6. 模板：负责人提供真实转换后，在两个场景演示；跨设备AR地图必须先补原生导入适配。

每项记录执行环境、程序版本、日期、步骤、实际结果、日志/截图和未通过原因。测试替身通过只证明调用与数据行为，不能证明真实光效。
