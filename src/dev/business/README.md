# 业务接口开发样例

所有内容仅供开发和测试。当前 App 没有注册这些 Mock，重建工厂会丢失内存记录。
示例图片、文件大小、哈希、原生捕获结果均为合成数据，不代表真实文件或设备。

从仓库根目录运行：

~~~sh
pnpm example:business
pnpm typecheck
pnpm lint
pnpm test
pnpm test:business-schema
~~~

Windows 项目终端可以使用 pnpm.cmd。使用 Development/Start-Terminal.cmd 进入团队仓库。
无需 iPhone、Xcode、模型权重或云账号即可运行本目录示例。

- runExample.ts：导出可以直接 await 调用的 runBusinessExample(log)。
- example.test.ts：通过已有 Vitest 工具执行示例，显示每一步结果。
- fixtures.ts：统一图片、快照、个人模板、AR 地图和工作区样例。
- mockServices.ts：独立内存服务，只模拟接口语义；不会读写文件、连接数据库或访问网络。
- mockServices.test.ts：保存、冲突、历史、分页、归属、订阅和未实现分支验证。

正常保存和恢复：create → commitRevision → get/listRevisions → prepareRestore → commitRevision。
prepareRestore 不改变 head、不操纵原生引擎，也不代表现场已对齐。
样例用内存数据代替重新捕获；真实 App 必须先应用选中的效果，再捕获实际结果后提交新版本。

模板：importRevision 分配个人库 ID，不应用到项目。
默认 missingReferenceTranslationStub 只演示无参考时的 missingReference；
提供参考后明确返回 NOT_IMPLEMENTED，不伪造空间转换。
正向提取测试使用注入式算法替身，也不证明算法正确。

真实文件导入、地址解析、上传、cloud 项目和同步均返回 NOT_IMPLEMENTED。
素材/地图登记只验证元数据和关系，不会证明文件存在或哈希正确。
数据库设计文档：../../../docs/database/README.md。
交接与接口说明：../../../docs/business/milestone-i.md。

## 后续批次样例

- pnpm example:local：真实 SQLite/文件的项目保存、重开、恢复；使用合成媒体与捕获数据。
- pnpm example:presets：真实 SQLite 的个人模板、不可变版本、跨项目准备/保存与来源重开；空间转换仅为固定输出的测试替身。
- 第一批 Mock 的限制只描述 mockServices，不代表正式 App 仍使用内存存储。
- 第三批接入说明：../../../docs/business/milestone-iii.md。
