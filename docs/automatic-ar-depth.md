# AR 设备默认深度与自动选面

两个 AR 入口共享原生管线。`openScene` 省略 `depthModel` 时，原生用 `ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth)` 检测：支持设备启用原始 `sceneDepth`，其余设备用 DA V2。显式 `depthModel` 或 `setDepthModel` 强制使用所选单目模型。照片入口仍默认 DA V2，保留原推理、缓存和存档流程。

`getCapabilities().supportsSceneDepth` 和状态里的同名字段表示设备能力；`depthSource` 表示实际选择（`sceneDepth`、`daV2Small`、`da3`），`depthSelection` 为 `deviceDefault` 或 `forcedModel`。`depthStatus` 为 `preparing`、`available`、`waiting`，不作为灯光编辑或保存的校准门槛。现存 `geometryStatus` 保留兼容。

`useDeviceDepth(context)` 恢复设备默认来源。`resumeAutomaticCalibration(context)` 解除手动锁定，清除旧深度并重新自动验证区域。`selectCalibration` 在单目模式锁定所选区域，直到明确解锁；即使平面丢失也不会自动改选。传感器模式无需手选校准，调用会返回 `SENSOR_DEPTH_NO_CALIBRATION`。这三类操作只更新几何/事件版本，不修改灯光 `stateRevision` 或 `appliedDraftSeq`。

单目路径从能放下 36 厘米方块的平面内寻找候选，优先保留当前可见区域。可用中心多边形与显示视锥作半平面交集，保证方块四角都在视野内，覆盖大平面质心/顶点在屏外但边缘仍可用的情况。投影面积至少占视野 0.3%；V2 还要求至少 8.5% 的轴深度跨度，DA3 仅拟合 scale，允许正视平面。每次最多取 3 块、共享一次模型输出和全图有效性准备，在候选投影包围框内验证拟合。首个成功即发布；已有当前区域成功时优先使用它；当前失败后，同一个替代区域连续两次通过才能接替。同一平面保留多个稳定区域；当前/待复核区域优先，其他槽位在同等尝试优先级内先保留不同平面代表。失败区域按最近尝试顺序轮询，不会永久占住其他清晰区域的槽位。仅胜者构造一次米制深度与网格。无候选、追踪或传感器数据空缺的 continuity 标记随最新帧传递，打断挑战者计数并拒绝空缺前在途结果与迟到状态；恢复后重新连续验证。

LiDAR 路径保留与 RGB 相同 ARFrame 的深度、置信度、内参和位姿。工作队列按最新帧合并，采用与单目相同的常规/温控限流。Float32 深度与 UInt8 置信度分别按实际行跨度读取，丢弃低置信度、非有限和超范围值，直接重建米制网格。此路径不加载 Core ML，也不调用模型预处理/预测。没有深度时保留最后有效结果并依现有 正常温控时 500–650 毫秒、高温限流时 800–950 毫秒时效淡出，继续等待同一传感器恢复，不回退到单目。

追踪正常、恢复已完成且 raycast 命中即可放灯或移动灯；第一次进入默认点光放置模式。未命中保留放置意图，继续点击即可。存档仍要求有效地图/追踪及现有版本屏障，恢复历史灯光无需等待深度校准。

Demo 的校准页展示候选范围/区域、当前区域、锁定状态和失败原因；LiDAR 显示实际传感器深度且禁用校准点击。对比页可选择设备默认、强制 V2 或 DA3。诊断沿用 FPS/覆盖率并增加 `successfulPredictionCount`（当前来源代际的有效模型输出数；LiDAR 为 0）、`firstDepthReadyMilliseconds`（本次来源启用到首个有效深度）、`lastRegionSwitchMilliseconds`（发现当前区域失效到替代区域发布）。后两项未发生时省略，切换来源后重计首次可用时间；它们不作为真机性能保证。

开发验证：Swift 核心测试覆盖独立行跨度、米制重建、V2/DA3 准入差别、最多三候选共享准备/一次网格、当前优先/连续换面、手动失效与显式解锁、无模型资源时传感器可用、来源版本与迟到结果隔离。ViewModel 测试覆盖默认放置、未命中保留、解锁不改灯光版本、无需校准的历史灯恢复；照片回归继续运行。模拟器和合成缓冲区不能替代设备传感器质量、方向对齐、真实一击放灯及动态遮挡验收。
