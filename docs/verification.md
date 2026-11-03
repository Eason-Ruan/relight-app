# 验证记录

记录日期：2026-11-03。本页记录本次迁移中已执行的检查，并明确保留待验收项；尚未完成完整 iOS / 真机 AR 验收。需求基线为[飞书文档 435 版](https://d5abb0zl2u.feishu.cn/wiki/VefNw02BgiwX7JkUr7kcaKwKn6f)，原生来源基线为 `Eason-Ruan/TypeGPU-relighting@e8ccdaa7`。

## 已执行

| 检查 | 执行入口 | 结果 | 证据范围 |
| --- | --- | --- | --- |
| TypeScript | `pnpm typecheck` | 通过 | 严格类型检查；包含原生桥接类型、MVVM、业务接口与 View |
| 架构边界 | `pnpm lint` | 通过 | 业务 Model 不引入 React/Expo/原生适配器；无原工作区或其他相机/渲染栈依赖 |
| JS 单元测试 | `pnpm test` | **21 项通过，0 失败** | ViewModel 生命周期、StrictMode 孤立 session 清理及串行创建、预览后启动、模拟器不启动 AR、前后台、事件排序、最终草稿、保存屏障、恢复、颜色转换与错误恢复 |
| Swift 核心测试 | `pnpm test:swift` 对应 SwiftPM 测试，受限环境命令见下 | **38 项通过，0 失败** | 7 项多维数组/掩码、3 项工作失效、11 项几何、3 项不可变存档、3 项 profiler、4 项参考图映射、3 项资源解析、4 项运行版本契约 |
| 模型下载安全测试 | `python3 -m unittest discover -s tools -p 'test_*.py'` | **9 项通过，0 失败** | ZIP/包哈希与安全解压、文件集合及已有产物保留等下载边界 |
| iOS JS / Hermes 导出 | `pnpm exec expo export --platform ios --output-dir /private/tmp/relight-app-js-export` | 通过 | 650 个模块，生成一个约 1.6 MB 的 iOS Hermes bundle；这不编译原生应用 |
| Mac Metal 数值检查 | `tools/validate_renderer.swift` 编译的宿主工具，读取编译后的 `RelightShaders.metallib` | 通过 | 真正执行宿主 GPU 预处理、合成与 G-buffer pipeline；具体检查见下 |

SwiftPM 首次直接运行在 Codex 受限环境中因用户缓存写权限及嵌套 sandbox 失败，未进入测试。随后使用临时缓存和 SwiftPM 的 `--disable-sandbox` 完成编译及上述 38 项测试；外层工作区限制仍然有效。实际成功命令为：

```sh
CLANG_MODULE_CACHE_PATH=/private/tmp/relight-clang-cache \
SWIFTPM_MODULECACHE_OVERRIDE=/private/tmp/relight-swift-modulecache \
swift test --disable-sandbox --package-path modules/spatial-relight
```

SwiftPM 测试目标不包含 Expo Module、原生 View、ARSession 或完整 RelightRuntime 的 iOS 宿主执行。JS 测试的原生替身仅用于验证 ViewModel；它们不构成原生桥接已经运行的证明。

Mac Metal 检查由原生实现任务执行，日志保存于本次工作目录外的 `/private/tmp/relight-metal-validation.log`。执行命令为 `/private/tmp/validate-relight-renderer /private/tmp/RelightShaders.metallib`，日志包括：

- 四种方向的 model/sensor/display 坐标往返；竖屏补边与裁剪后有效区域排除。
- Swift/Metal uniform 布局一致，GPU BGRA 输入通道符合预期。
- 中央 ROI 的 GPU coverage 计数正确；禁用补光时 coverage 为零。
- 强度为零、深度过期时输出逐字节等于相机模式；正强度确实增加 RGB 光照。
- 世界表面 G-buffer pipeline 创建成功；竖屏 GPU 输入方向正确、完整垂直视野保留，补边使用 ImageNet 均值。

这些检查使用 Mac GPU 和构造输入，不启动 ARSession、不调用真实相机或证明 iPhone 的 ANE 分配/联合帧率。迁入的 `DA3Small.host-validation.json` 是来源基线的历史主机数值报告，本次未重新进行模型转换或数值报告生成。

## 待执行 / 待补充

| 检查 | 当前记录 | 通过条件 |
| --- | --- | --- |
| 完整 iOS simulator 原生构建 | **待补充，尚不标记通过** | 固定模型与 Pods 资源进入应用；Swift/ObjC++/Metal/Core ML 编译、链接及打包成功 |
| `RelightTests` iOS 宿主测试 | **待补充，尚不标记通过** | 在 simulator 内加载真实模块资源，验证注册表、原生 View/Runtime 绑定及错误边界 |
| `RelightUITests` Release UI 测试 | **待补充，尚不标记通过** | 实际启动应用、反复进入/返回编辑器、旋转；原生预览 testID 可见、模型状态就绪、保持不支持 AR 提示 |
| 真机 AR 全链路 | **未执行** | 下方真机清单通过并记录设备、系统、构建配置与结果 |
| 真机性能与 ANE / 温控 | **未执行** | 真机 Instruments 与持续运行数据；不从宿主模型耗时推断 |

首轮 fresh clone Release 构建发现 Metal 编译脚本未创建 AIR 中间产物目录；podspec 已补充目录创建，修复后的完整构建结果尚待补充，当前不据此标记通过。

仓库维护 `ios/RelightTests` / `ios/RelightUITests` 测试源码及共享 `Relight` / `RelightUI` scheme。重新生成 iOS 工程后按 README 执行 `tools/configure_test_host.rb`，再执行 `pnpm pods`（即 `rbenv exec bundle exec ruby tools/install_pods.rb`）。安装器验证固定依赖图及标准化的 ExpoModulesCore Podspec，处理 checkout 路径导致的唯一校验值变化；不直接使用跨路径不兼容的 `pod install --deployment`。宿主测试入口为 `Relight` Debug `test`，UI 入口为 `RelightUI` Release `test`；实际运行时需选定已安装的 iPhone simulator，并保存 Xcode 结果包。

## 后续真机清单

- [ ] 在支持 ARKit 的 iOS 26+ iPhone 上验证授权、扫描、校准与放灯；横竖屏 raycast 位置一致。
- [ ] 核对四种预览、灯高 0–3 m、强度 0–4 倍、任意 RGB，以及滑动最终值在保存中一致。
- [ ] 保存后退出，在原场景根据参考图恢复；等待重定位并重新校准，不能提前宣告现场对齐。
- [ ] 验证前后台与返回后资源清理；拒绝权限、追踪丢失、模型失败和异步原生错误可见。
- [ ] 记录真实联合负载、帧率、ANE 实际分配及持续温控，保留测量条件和证据。
