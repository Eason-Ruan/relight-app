import ARKit
import Foundation
import UIKit
import simd

struct SessionStatus: Equatable, Sendable {
    var epoch: UInt64 = 0
    var tracking = "initializing"
    var mapping = "notAvailable"
    var canSave = false
    var restoring = false
    var restoreTimedOut = false
    var calibrationSelected = false
    var calibrationLocked = false
    var candidateCount = 0
    var depthRevision: UInt64 = 0
}

/// Every AR operation, delegate callback and its completion uses this serial queue.
/// Completion means ARKit/exchange mutation has happened, never merely that work was enqueued.
final class SessionCoordinator: NSObject, ARSessionDelegate, @unchecked Sendable {
    private let session = ARSession()
    private let queue = DispatchQueue(label: "relight.ar-session", qos: .userInteractive)
    private let exchange: FrameExchange
    private let profiler: PipelineProfiler?
    private let onFrame: (FramePacket) -> Void
    private let onStatus: (SessionStatus) -> Void
    private let onMessage: (UInt64, String) -> Void
    private let onLight: (UInt64, LightState) -> Void
    private let onError: (UInt64, RelightError) -> Void
    private var orientation: UIInterfaceOrientation = .portrait
    private var viewport = CGSize(width: 720, height: 960)
    private var epoch: UInt64 = 0
    private var frameID: UInt64 = 0
    private var lastStatusTime: TimeInterval = 0
    private var minimumFrameTime: TimeInterval = 0
    private var stableSince: TimeInterval?
    private var selectedPlane: UUID?
    private var footprintCache: [UUID: (boundary: [SIMD2<Float>], centers: [SIMD2<Float>])] = [:]
    private var calibrationAnchorID: UUID?
    private var selectedLocalPoint = SIMD3<Float>.zero
    private var patch: CalibrationPatch?
    private var calibrationLocked = false
    private var usesSceneDepth = false
    private var freePlacement = false
    private var requiresDepthVariation = true
    private var continuity = CalibrationContinuity()
    private var automaticCenters: [UUID: [(point: SIMD2<Float>, id: UUID)]] = [:]
    private var lampAnchors: [UUID: ARAnchor] = [:]
    private var restoreStart: TimeInterval?
    private var expectedLampNames: Set<String> = []
    private var restoredLampNames: Set<String> = []
    private var restoreTimedOut = false
    private var isPaused = true
    private var isClosed = false

    init(exchange: FrameExchange, profiler: PipelineProfiler? = nil, onFrame: @escaping (FramePacket) -> Void,
         onStatus: @escaping (SessionStatus) -> Void, onMessage: @escaping (UInt64, String) -> Void,
         onLight: @escaping (UInt64, LightState) -> Void, onError: @escaping (UInt64, RelightError) -> Void) {
        self.profiler = profiler; self.exchange = exchange; self.onFrame = onFrame
        self.onStatus = onStatus; self.onMessage = onMessage; self.onLight = onLight; self.onError = onError
        super.init(); session.delegate = self; session.delegateQueue = queue
    }

    @MainActor func connectCoaching(_ overlay: ARCoachingOverlayView) {
        overlay.session = session
    }

    private func perform<T>(_ body: @escaping () throws -> T) async throws -> T {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                do { continuation.resume(returning: try body()) }
                catch { continuation.resume(throwing: error) }
            }
        }
    }
    private func requireActive(_ expectedEpoch: UInt64) throws {
        guard !isClosed, !isPaused, epoch == expectedEpoch else {
            throw RelightError(code: "STALE_OPERATION", message: "The AR scene changed before this operation could run.")
        }
    }
    func cameraPose(epoch expectedEpoch:UInt64) async throws -> [String:Any] {
        try await perform {
            try self.requireActive(expectedEpoch)
            guard let frame=self.session.currentFrame,case .normal=frame.camera.trackingState else {
                throw RelightError(code:"TRACKING_NOT_READY",message:"请等待相机追踪稳定后再保存或套用方案。")
            }
            let transform=frame.camera.transform
            let rotation=simd_float3x3(columns:(
                SIMD3(transform.columns.0.x,transform.columns.0.y,transform.columns.0.z),
                SIMD3(transform.columns.1.x,transform.columns.1.y,transform.columns.1.z),
                SIMD3(transform.columns.2.x,transform.columns.2.y,transform.columns.2.z)))
            let q=simd_quatf(rotation).vector
            return ["positionM":["x":Double(transform.columns.3.x),"y":Double(transform.columns.3.y),"z":Double(transform.columns.3.z)],
                    "orientationQuat":[Double(q.x),Double(q.y),Double(q.z),Double(q.w)]]
        }
    }
    func setViewport(_ size: CGSize, orientation: UIInterfaceOrientation) async throws {
        try await perform {
            guard !self.isClosed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
            self.viewport = size; self.orientation = orientation
        }
    }
    func run(epoch: UInt64, map: ARWorldMap? = nil, light: LightState? = nil) async throws {
        try await run(epoch: epoch, map: map, lights: light.map { [$0] } ?? [])
    }
    func run(epoch: UInt64, map: ARWorldMap? = nil, lights: [LightState], sceneDepth: Bool = false, model: DepthModelKind = .defaultModel, freePlacement: Bool = false, frontFacing: Bool = false) async throws {
        try await perform {
            guard !self.isClosed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
            self.epoch = epoch; self.isPaused = false; self.patch = nil; self.selectedPlane = nil
            self.calibrationLocked = false; self.usesSceneDepth = sceneDepth && !frontFacing; self.requiresDepthVariation = model.usesAffineDisparity
            self.automaticCenters.removeAll()
            self.footprintCache.removeAll()
            self.calibrationAnchorID = nil; self.lampAnchors.removeAll(); self.stableSince = nil; self.lastStatusTime = 0
            self.minimumFrameTime = ProcessInfo.processInfo.systemUptime
            self.restoreStart = map == nil ? nil : self.minimumFrameTime
            self.expectedLampNames = map == nil ? [] : Set(lights.map(\.anchorName))
            self.restoredLampNames.removeAll(); self.restoreTimedOut = false
            self.freePlacement = freePlacement
            let configuration: ARConfiguration
            if frontFacing {
                guard map == nil, ARFaceTrackingConfiguration.isSupported, ARFaceTrackingConfiguration.supportsWorldTracking else {
                    throw RelightError(code:"FRONT_CAMERA_UNAVAILABLE",message:"这台设备不支持前置相机的空间追踪。")
                }
                let face=ARFaceTrackingConfiguration()
                face.isWorldTrackingEnabled=true
                face.isLightEstimationEnabled=false
                configuration=face
            } else {
                let world=ARWorldTrackingConfiguration()
                world.planeDetection = freePlacement ? [] : [.horizontal, .vertical]
                if sceneDepth && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) { world.frameSemantics.insert(.sceneDepth) }
                world.worldAlignment = .gravity; world.isLightEstimationEnabled = false
                world.videoHDRAllowed = false
                if let format = ARWorldTrackingConfiguration.supportedVideoFormats
                    .filter({ $0.framesPerSecond >= 60 && $0.imageResolution.width >= 960 })
                    .min(by: { $0.imageResolution.width * $0.imageResolution.height < $1.imageResolution.width * $1.imageResolution.height }) {
                    world.videoFormat = format
                }
                world.initialWorldMap = map
                configuration=world
            }
            self.exchange.update {
                $0.beginARSession(epoch: epoch, lights: lights, awaitingRelocalization: map != nil)
            }
            self.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        }
    }
    func setDepthSource(sceneDepth: Bool, model: DepthModelKind, epoch: UInt64) async throws {
        try await perform {
            try self.requireActive(epoch)
            self.usesSceneDepth = sceneDepth; self.requiresDepthVariation = model.usesAffineDisparity
            guard let configuration = self.session.configuration as? ARWorldTrackingConfiguration else { return }
            if sceneDepth && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) { configuration.frameSemantics.insert(.sceneDepth) }
            else { configuration.frameSemantics.remove(.sceneDepth) }
            self.session.run(configuration)
        }
    }
    func resumeAutomaticCalibration(epoch: UInt64) async throws {
        try await perform {
            try self.requireActive(epoch)
            self.calibrationLocked = false; self.patch = nil; self.selectedPlane = nil
            if let id = self.calibrationAnchorID, let anchor = self.session.currentFrame?.anchors.first(where: { $0.identifier == id }) {
                self.session.remove(anchor: anchor)
            }
            self.calibrationAnchorID = nil
            self.exchange.update { $0.depth = nil; $0.depthRevision += 1; $0.calibrationLocked = false; $0.selectedCalibration = nil; $0.calibrationFailures = [:]; $0.pendingCalibrationID = nil }
        }
    }
    func pause(epoch: UInt64) async throws {
        try await perform {
            self.isPaused = true; self.epoch = epoch; self.session.pause(); self.stableSince = nil
            self.exchange.update { $0.epoch = epoch; $0.frame = nil; $0.depth = nil; $0.lightingEnabled = false }
        }
    }
    func resume(epoch: UInt64, sceneDepth: Bool, model: DepthModelKind) async throws {
        try await perform {
            guard !self.isClosed, let configuration = self.session.configuration else {
                throw RelightError(code: "NOT_STARTED", message: "Start the AR scene before resuming it.")
            }
            self.usesSceneDepth = sceneDepth; self.requiresDepthVariation = model.usesAffineDisparity
            if let world = configuration as? ARWorldTrackingConfiguration {
                if sceneDepth && ARWorldTrackingConfiguration.supportsFrameSemantics(.sceneDepth) { world.frameSemantics.insert(.sceneDepth) }
                else { world.frameSemantics.remove(.sceneDepth) }
            }
            self.epoch = epoch; self.isPaused = false; self.stableSince = nil
            self.minimumFrameTime = ProcessInfo.processInfo.systemUptime
            self.exchange.update { $0.epoch = epoch; $0.lightingEnabled = self.restoreStart == nil && !self.restoreTimedOut }
            self.session.run(configuration)
        }
    }
    func close(epoch: UInt64) async {
        _ = try? await perform {
            self.epoch = epoch; self.isClosed = true; self.isPaused = true; self.session.pause()
            self.session.delegate = nil; self.patch = nil; self.lampAnchors.removeAll(); self.expectedLampNames.removeAll(); self.restoredLampNames.removeAll()
            self.exchange.update { $0.frame = nil; $0.depth = nil; $0.lights = []; $0.lightingEnabled = false; $0.epoch = epoch }
        }
    }
    func calibrate(at point: CGPoint, epoch: UInt64) async throws {
        try await perform {
            try self.requireActive(epoch)
            guard self.restoreStart == nil, !self.restoreTimedOut, let frame = self.session.currentFrame,
                  case .normal = frame.camera.trackingState, let stable = self.stableSince,
                  frame.timestamp - stable >= 0.5 else {
                throw RelightError(code: "TRACKING_NOT_READY", message: "请缓慢横移手机，等追踪稳定后再点击。")
            }
            guard let hit = self.raycast(point), let plane = hit.anchor as? ARPlaneAnchor else {
                throw RelightError(code: "NO_PLANE", message: "没有点到已识别的平面。请对准桌边或地面纹理，缓慢左右移动手机。")
            }
            let local = simd_inverse(plane.transform) * hit.worldTransform.columns.3
            let footprint = self.footprint(for: plane)
            let tap = SIMD2(local.x, local.z)
            guard let center = CalibrationFootprint.center(near: tap, in: footprint.centers) else {
                throw RelightError(code: "CALIBRATION_PATCH_TOO_SMALL", message: "请点平面靠内的位置；如果可见范围较小，请沿平面缓慢横移，扫出能放下 36 厘米方框的区域。")
            }
            self.calibrationLocked = true
            self.selectedPlane = plane.identifier
            self.selectedLocalPoint = SIMD3(center.x, local.y, center.y)
            self.updatePatch(plane)
            // ARKit may merge/remove a detected plane while its physical surface is still present.
            // Track the validated patch in its own anchor at the tapped point.
            var transform = plane.transform
            transform.columns.3 = plane.transform * SIMD4(self.selectedLocalPoint, 1)
            let reference = ARAnchor(transform: transform)
            if let id = self.calibrationAnchorID, let previous = frame.anchors.first(where: { $0.identifier == id }) {
                self.session.remove(anchor: previous)
            }
            self.calibrationAnchorID = reference.identifier
            self.session.add(anchor: reference)
            self.exchange.update { $0.depth = nil; $0.depthRevision += 1; $0.calibrationLocked = true; $0.selectedCalibration = self.patch; $0.calibrationFailures = [:]; $0.pendingCalibrationID = nil }
        }
    }
    func placeLight(at point: CGPoint, epoch: UInt64) async throws -> LightState {
        let existing = exchange.read().lights.first
        return try await placeLight(at: point, epoch: epoch,
                                    lightId: existing?.lightId ?? UUID().uuidString.lowercased(), kind: existing?.kind ?? "point")
    }
    func placeLight(at point: CGPoint, epoch: UInt64, lightId: String, kind: String, displayedFrame: FramePacket? = nil) async throws -> LightState {
        try await perform {
            try self.requireActive(epoch)
            let position: SIMD3<Float>
            var cameraOrigin: SIMD3<Float>?
            if self.freePlacement {
                let frame = try self.placementFrame(epoch: epoch, displayed: displayedFrame)
                cameraOrigin = ReconstructProjection.origin(frame)
                position = ReconstructProjection.worldPoint(point, distance: 1, frame: frame)
            } else {
                guard self.restoreStart == nil, !self.restoreTimedOut, let frame = self.session.currentFrame,
                      case .normal = frame.camera.trackingState, let hit = self.raycast(point) else {
                    throw RelightError(code: "NO_PLANE", message: "Tap a recognized surface during normal tracking.")
                }
                let p = hit.worldTransform.columns.3
                position = SIMD3(p.x, p.y, p.z)
            }
            let current = self.exchange.read().lights
            let existing = current.first { $0.lightId == lightId }
            guard existing != nil || current.filter(\.enabled).count < 8 else {
                throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "A scene supports up to eight enabled lights.")
            }
            var light = existing ?? LightState(basePosition: .zero)
            light.lightId = lightId
            if existing == nil { light.kind = kind }
            light.basePosition = self.freePlacement ? position - SIMD3(0,light.height,0) : position
            if existing == nil, light.kind != "point" {
                let direction = cameraOrigin.map { position - $0 } ?? (light.basePosition - light.worldPosition)
                light.orientationQuat = Self.orientation(toward: direction)
            }
            light.updateAimOrientation()
            self.replaceLamp(light)
            return light
        }
    }
    func aimLight(at point: CGPoint, epoch: UInt64, lightId: String, displayedFrame: FramePacket? = nil,
                  surfaceTarget: SIMD3<Float>? = nil) async throws -> LightState {
        try await perform {
            try self.requireActive(epoch)
            let target: SIMD3<Float>
            if self.freePlacement {
                let frame = try self.placementFrame(epoch: epoch, displayed: displayedFrame)
                if let surfaceTarget {
                    target = surfaceTarget
                } else {
                    let distance = self.exchange.read().lights.first(where: { $0.lightId == lightId }).map {
                        simd_distance($0.worldPosition, ReconstructProjection.origin(frame))
                    } ?? 1
                    target = ReconstructProjection.worldPoint(point, distance: distance + 0.5, frame: frame)
                }
            } else {
                guard self.restoreStart == nil, !self.restoreTimedOut, let frame = self.session.currentFrame,
                      case .normal = frame.camera.trackingState, let hit = self.raycast(point) else {
                    throw RelightError(code: "NO_PLANE", message: "Tap a recognized surface to aim this light.")
                }
                let p = hit.worldTransform.columns.3
                target = SIMD3(p.x,p.y,p.z)
            }
            guard var light = self.exchange.read().lights.first(where: { $0.lightId == lightId }) else {
                throw RelightError(code: "LIGHT_NOT_FOUND", message: "The selected light no longer exists.")
            }
            let direction = target - light.worldPosition
            guard simd_length_squared(direction) > 0.000001 else {
                throw RelightError(code: "INVALID_AIM", message: "Aim at a surface away from the light emitter.")
            }
            light.orientationQuat = Self.orientation(toward: direction)
            light.aimTarget = PositionM(x:target.x,y:target.y,z:target.z)
            self.replaceLamp(light)
            return light
        }
    }
    private func placementFrame(epoch: UInt64, displayed: FramePacket? = nil) throws -> FramePacket {
        guard restoreStart == nil, !restoreTimedOut, let frame = displayed ?? exchange.read().shownFrame,
              frame.trackingNormal, frame.geometry.epoch == epoch,
              let current = session.currentFrame, case .normal = current.camera.trackingState else {
            throw RelightError(code: "TRACKING_NOT_READY", message: "等待正常追踪和相机画面后再放灯。")
        }
        return frame
    }

    func commitFreeMove(lightId: String, position: SIMD3<Float>, epoch: UInt64) async throws {
        try await perform {
            try self.requireActive(epoch)
            _ = try self.placementFrame(epoch: epoch)
            guard self.freePlacement, var light = self.exchange.read().lights.first(where: { $0.lightId == lightId }) else {
                throw RelightError(code: "LIGHT_NOT_FOUND", message: "所选灯已经移除。")
            }
            light.basePosition = position - SIMD3(0, light.height, 0)
            light.updateAimOrientation()
            self.replaceLamp(light)
        }
    }
    private static func orientation(toward direction: SIMD3<Float>) -> [Float] {
        guard simd_length_squared(direction) > 0.000001 else { return [0,0,0,1] }
        let q = simd_quatf(from: SIMD3<Float>(0,0,-1), to: simd_normalize(direction)).vector
        return [q.x,q.y,q.z,q.w]
    }
    func applyLight(_ light: LightState?, epoch: UInt64) async throws {
        try await applyLights(light.map { [$0] } ?? [], epoch: epoch)
    }
    func applyLights(_ lights: [LightState], epoch: UInt64, ambientExposure: Float? = nil) async throws {
        try await perform {
            try self.requireActive(epoch)
            guard lights.filter(\.enabled).count <= 8,
                  Set(lights.map(\.id)).count == lights.count,
                  Set(lights.map(\.lightId)).count == lights.count else {
                throw RelightError(code: "INVALID_LIGHTS", message: "Lights require unique IDs and at most eight enabled emitters.")
            }
            let ids = Set(lights.map(\.id))
            for id in Array(self.lampAnchors.keys) where !ids.contains(id) {
                if let anchor = self.lampAnchors.removeValue(forKey: id) { self.session.remove(anchor: anchor) }
            }
            self.expectedLampNames.formIntersection(Set(lights.map(\.anchorName)))
            self.restoredLampNames.formIntersection(self.expectedLampNames)
            let previous = self.exchange.read().lights
            for light in lights {
                self.updateLampAnchor(light, previous: previous.first { $0.id == light.id })
            }
            self.exchange.update {
                $0.lights = lights
                if let ambientExposure { $0.ambientExposure = ambientExposure }
            }
        }
    }
    private func updateLampAnchor(_ light: LightState, previous: LightState?) {
        if previous == nil || previous?.basePosition != light.basePosition || lampAnchors[light.id] == nil {
            if let anchor = lampAnchors[light.id] { session.remove(anchor: anchor) }
            var transform = matrix_identity_float4x4
            transform.columns.3 = SIMD4(light.basePosition, 1)
            let anchor = ARAnchor(name: light.anchorName, transform: transform)
            lampAnchors[light.id] = anchor; session.add(anchor: anchor)
        }
    }
    private func replaceLamp(_ light: LightState) {
        let previous = exchange.read().lights.first { $0.id == light.id }
        updateLampAnchor(light, previous: previous)
        // A gesture is one document mutation; batched applyLights bypasses this
        // helper and publishes its complete collection once after all anchor edits.
        exchange.update {
            if let index = $0.lights.firstIndex(where: { $0.id == light.id }) { $0.lights[index] = light }
            else { $0.lights.append(light) }
        }
    }
    func captureMap(epoch: UInt64) async throws -> ARWorldMap {
        try await withCheckedThrowingContinuation { continuation in
            queue.async {
                do {
                    try self.requireActive(epoch)
                    guard let frame = self.session.currentFrame, self.canSaveMap(frame) else {
                        throw RelightError(code: "MAP_NOT_READY", message: "请对准有纹理的物体缓慢横移手机，等待空间追踪和地图准备就绪后保存。")
                    }
                    self.session.getCurrentWorldMap { map, error in
                        self.queue.async {
                            do {
                                try self.requireActive(epoch)
                                if let map { continuation.resume(returning: map) }
                                else { continuation.resume(throwing: error ?? RelightError(code: "MAP_CAPTURE_FAILED", message: "ARKit could not capture a world map.")) }
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                } catch { continuation.resume(throwing: error) }
            }
        }
    }

    private func mappingStatus(_ frame: ARFrame) -> String {
        switch frame.worldMappingStatus {
        case .mapped: return "mapped"
        case .extending: return "extending"
        case .limited: return "limited"
        default: return "notAvailable"
        }
    }

    private func canSaveMap(_ frame: ARFrame) -> Bool {
        let normal: Bool
        if case .normal = frame.camera.trackingState { normal = true } else { normal = false }
        return WorldMapSavePolicy.canSave(mapping: mappingStatus(frame), trackingNormal: normal,
            restoring: restoreStart != nil, restoreTimedOut: restoreTimedOut)
    }

    private func raycast(_ point: CGPoint) -> ARRaycastResult? {
        guard let frame = session.currentFrame else { return nil }
        let uv = point.applying(frame.displayTransform(for: orientation, viewportSize: viewport).inverted())
        let pixel = SIMD3(Float(uv.x * CGFloat(CVPixelBufferGetWidth(frame.capturedImage))),
                          Float(uv.y * CGFloat(CVPixelBufferGetHeight(frame.capturedImage))), 1)
        let cvRay = simd_inverse(frame.camera.intrinsics) * pixel
        let direction = frame.camera.transform * SIMD4(cvRay.x, -cvRay.y, -cvRay.z, 0)
        let origin = frame.camera.transform.columns.3
        let query = ARRaycastQuery(origin: SIMD3(origin.x, origin.y, origin.z),
            direction: simd_normalize(SIMD3(direction.x, direction.y, direction.z)),
            allowing: .existingPlaneGeometry, alignment: .any)
        return session.raycast(query).first
    }
    private func footprint(for plane: ARPlaneAnchor) -> (boundary: [SIMD2<Float>], centers: [SIMD2<Float>]) {
        let boundary = plane.geometry.boundaryVertices.map { SIMD2($0.x, $0.z) }
        if let cached = footprintCache[plane.identifier], cached.boundary == boundary { return cached }
        let footprint = (boundary, CalibrationFootprint.selectableCenters(in: boundary))
        footprintCache[plane.identifier] = footprint
        return footprint
    }
    private func updatePatch(_ plane: ARPlaneAnchor) {
        var transform = plane.transform
        transform.columns.3 = plane.transform * SIMD4(selectedLocalPoint, 1)
        updatePatch(id: plane.identifier, transform: transform)
    }
    private func updatePatch(id: UUID, transform: simd_float4x4) {
        let world = transform.columns.3
        let x = transform.columns.0, y = transform.columns.1, z = transform.columns.2
        patch = CalibrationPatch(anchorID: id, center: SIMD3(world.x, world.y, world.z),
            normal: simd_normalize(SIMD3(y.x,y.y,y.z)), tangent: simd_normalize(SIMD3(x.x,x.y,x.z)),
            bitangent: simd_normalize(SIMD3(z.x,z.y,z.z)), halfExtent: CalibrationFootprint.halfExtent)
    }
    func session(_ session: ARSession, didUpdate frame: ARFrame) {
        guard !isPaused, !isClosed, frame.timestamp >= minimumFrameTime else { return }
        let start = PipelineProfiler.now
        let normal: Bool
        let tracking: String
        switch frame.camera.trackingState {
        case .normal: normal = true; tracking = "normal"
        case .notAvailable: normal = false; tracking = "unavailable"
        case .limited(let reason):
            normal = false
            switch reason {
            case .initializing: tracking = "initializing"
            case .relocalizing: tracking = "relocalizing"
            default: tracking = "limited"
            }
        }
        if normal { if stableSince == nil { stableSince = frame.timestamp } } else { stableSince = nil }
        if let restore = restoreStart {
            if normal && expectedLampNames.isSubset(of: restoredLampNames) {
                restoreStart = nil; expectedLampNames.removeAll(); restoredLampNames.removeAll(); exchange.update { $0.lightingEnabled = true }
                onMessage(epoch, "Map and lights restored. Depth preparation resumes automatically.")
            } else if ProcessInfo.processInfo.systemUptime - restore >= 30 {
                restoreTimedOut = true; restoreStart = nil
                exchange.update { $0.lightingEnabled = false; $0.depth = nil }
                onError(epoch, RelightError(code: "RELOCALIZATION_TIMEOUT", message: "Relocalization timed out. Return to the reference viewpoint or create a new scene."))
            }
        }
        if let id = selectedPlane, let plane = frame.anchors.first(where: { $0.identifier == id }) as? ARPlaneAnchor {
            updatePatch(plane)
        } else if let id = calibrationAnchorID, let reference = frame.anchors.first(where: { $0.identifier == id }) {
            updatePatch(id: id, transform: reference.transform)
        }
        frameID += 1
        let geometry = FrameGeometry(id: frameID, timestamp: frame.timestamp, epoch: epoch,
            imageWidth: CVPixelBufferGetWidth(frame.capturedImage), imageHeight: CVPixelBufferGetHeight(frame.capturedImage),
            intrinsics: frame.camera.intrinsics, cameraToWorld: frame.camera.transform)
        profiler?.latency(.arDelivery, frame: geometry, until: start)
        defer { profiler?.record(.arCallback, frame: geometry.id, epoch: epoch, start: start, milliseconds: (PipelineProfiler.now-start)*1000, note: tracking) }
        let projection = frame.camera.projectionMatrix(for: orientation, viewportSize: viewport, zNear: 0.05, zFar: 20)
            * frame.camera.viewMatrix(for: orientation) * frame.camera.transform
        var packet = FramePacket(geometry: geometry, image: frame.capturedImage,
            displayTransform: frame.displayTransform(for: orientation, viewportSize: viewport), projection: projection,
            trackingNormal: normal && restoreStart == nil && !restoreTimedOut, calibration: calibrationLocked ? patch : exchange.read().selectedCalibration)
        packet.productReconstructAR = freePlacement && exchange.read().productPreview
        if packet.productReconstructAR, packet.trackingNormal, let points = frame.rawFeaturePoints?.points, !points.isEmpty {
            // Sampling is bounded before the source frame leaves the AR queue.
            let step = max(1,Int(ceil(Double(points.count)/256)))
            packet.reconstructFeaturePoints = stride(from:0,to:points.count,by:step).map { points[$0] }
        }
        packet.calibrationLocked = calibrationLocked
        if usesSceneDepth, let sensor = frame.sceneDepth {
            packet.sceneDepth = SensorDepthBuffers(depth: sensor.depthMap, confidence: sensor.confidenceMap)
        }
        let display = packet.displayTransform
        if !freePlacement && !calibrationLocked && !usesSceneDepth && packet.trackingNormal {
            var ranked: [RankedCalibrationCandidate] = []
            let feedback = exchange.read()
            let current = feedback.selectedCalibration?.anchorID
            for case let plane as ARPlaneAnchor in frame.anchors {
                let region = footprint(for: plane).centers
                guard !region.isEmpty else { continue }
                func makeCandidate(_ center: SIMD2<Float>, id: UUID) -> CalibrationPatch {
                    let p = plane.transform * SIMD4(center.x,0,center.y,1)
                    return CalibrationPatch(anchorID: id, center: SIMD3(p.x,p.y,p.z),
                        normal: SIMD3(plane.transform.columns.1.x,plane.transform.columns.1.y,plane.transform.columns.1.z),
                        tangent: SIMD3(plane.transform.columns.0.x,plane.transform.columns.0.y,plane.transform.columns.0.z),
                        bitangent: SIMD3(plane.transform.columns.2.x,plane.transform.columns.2.y,plane.transform.columns.2.z), halfExtent: CalibrationFootprint.halfExtent)
                }
                func score(_ candidate: CalibrationPatch) -> Float? {
                    CalibrationCandidateRanking.score(candidate, geometry: geometry, displayTransform: display, requiresDepthVariation: requiresDepthVariation)
                }
                let visible = CalibrationCandidateRanking.visibleCenters(in: region, planeToWorld: plane.transform,
                    geometry: geometry, displayTransform: display)
                guard !visible.isEmpty else { continue }
                var pool: [(point: SIMD2<Float>, candidate: RankedCalibrationCandidate)] = []
                for cached in automaticCenters[plane.identifier] ?? [] {
                    guard let inside = CalibrationFootprint.center(near: cached.point, in: region),
                          simd_distance_squared(inside,cached.point) < 0.00000001 else { continue }
                    let candidate = makeCandidate(cached.point,id:cached.id)
                    if let value = score(candidate) { pool.append((cached.point,RankedCalibrationCandidate(patch:candidate,planeID:plane.identifier,score:value))) }
                }
                let centroid = visible.reduce(SIMD2<Float>.zero,+) / Float(visible.count)
                let centers = [centroid] + visible.prefix(8).map { $0 * 0.8 + centroid * 0.2 }
                for center in centers where !pool.contains(where: {simd_distance_squared($0.point,center) < 0.0144}) {
                    let candidate = makeCandidate(center,id:UUID())
                    if let value = score(candidate) { pool.append((center,RankedCalibrationCandidate(patch:candidate,planeID:plane.identifier,score:value))) }
                }
                // Bounded stable identities survive partial occlusion; failed blocks are retried fairly.
                let retained = CalibrationCandidateRanking.choose(pool.map(\.candidate),currentID:current,
                    pendingID:feedback.pendingCalibrationID,failures:feedback.calibrationFailures,limit:12)
                let ids = Set(retained.map(\.anchorID))
                let keep = pool.filter {ids.contains($0.candidate.patch.anchorID)}
                automaticCenters[plane.identifier] = keep.map {($0.point,$0.candidate.patch.anchorID)}
                ranked += keep.map(\.candidate)
            }
            packet.calibrationCandidates = CalibrationCandidateRanking.choose(ranked,currentID:current,
                pendingID:feedback.pendingCalibrationID,failures:feedback.calibrationFailures)
        }
        let usable = packet.trackingNormal && (usesSceneDepth ? packet.sceneDepth != nil : (calibrationLocked ? packet.calibration != nil : !packet.calibrationCandidates.isEmpty))
        packet.calibrationContinuity = continuity.observe(usable: usable)
        exchange.update { $0.candidateCount = packet.calibrationCandidates.count; $0.calibrationContinuity = packet.calibrationContinuity }
        if exchange.read().mode == .calibration {
            for candidate in packet.calibrationCandidates {
                let u = candidate.tangent * candidate.halfExtent, v = candidate.bitangent * candidate.halfExtent, c = candidate.center
                packet.selectableOutlines.append([c-u-v,c+u-v,c+u+v,c-u+v])
            }
            for case let plane as ARPlaneAnchor in frame.anchors {
                let footprint = footprint(for: plane)
                func worldPoint(_ local: SIMD2<Float>) -> SIMD3<Float> {
                    let p = plane.transform * SIMD4(local.x, 0, local.y, 1)
                    return SIMD3(p.x, p.y, p.z)
                }
                packet.planeOutlines.append(footprint.boundary.map(worldPoint))
                if !footprint.centers.isEmpty {
                    packet.selectableOutlines.append(footprint.centers.map(worldPoint))
                }
            }
        }
        exchange.update { if $0.epoch == epoch { $0.frame = packet } }
        onFrame(packet)
        if frame.timestamp-lastStatusTime >= 0.25 {
            lastStatusTime = frame.timestamp
            onStatus(SessionStatus(epoch: epoch, tracking: restoreStart == nil ? tracking : "relocalizing", mapping: mappingStatus(frame),
                canSave: canSaveMap(frame),
                restoring: restoreStart != nil, restoreTimedOut: restoreTimedOut, calibrationSelected: calibrationLocked ? patch != nil : exchange.read().selectedCalibration != nil,
                calibrationLocked: calibrationLocked, candidateCount: packet.calibrationCandidates.count, depthRevision: exchange.read().depthRevision))
        }
    }
    func session(_ session: ARSession, didAdd anchors: [ARAnchor]) { updateAnchors(anchors) }
    func session(_ session: ARSession, didUpdate anchors: [ARAnchor]) { updateAnchors(anchors) }
    private func updateAnchors(_ anchors: [ARAnchor]) {
        guard !isPaused, !isClosed else { return }
        for anchor in anchors {
            guard let name = anchor.name,
                  var light = exchange.read().lights.first(where: { $0.anchorName == name }) else { continue }
            if expectedLampNames.contains(name), restoreStart != nil, lampAnchors[light.id] == nil {
                restoredLampNames.insert(name); lampAnchors[light.id] = anchor
            }
            // A removed/replaced anchor may arrive late. Matching its name alone is
            // insufficient: only the currently installed native anchor owns this light.
            guard lampAnchors[light.id]?.identifier == anchor.identifier else { continue }
            let p = anchor.transform.columns.3
            guard light.basePosition != SIMD3(p.x,p.y,p.z) else { continue }
            light.basePosition = SIMD3(p.x,p.y,p.z)
            var accepted = false
            exchange.update {
                guard let index = $0.lights.firstIndex(where: { $0.id == light.id }) else { return }
                $0.lights[index] = light; accepted = true
            }
            if accepted { onLight(epoch, light) }
        }
    }
    func session(_ session: ARSession, didRemove anchors: [ARAnchor]) {
        guard !isPaused, !isClosed else { return }
        for anchor in anchors {
            footprintCache.removeValue(forKey: anchor.identifier)
            automaticCenters.removeValue(forKey: anchor.identifier)
            if let id = lampAnchors.first(where: { $0.value.identifier == anchor.identifier })?.key {
                lampAnchors.removeValue(forKey: id)
                if let name = anchor.name { restoredLampNames.remove(name) }
            }
        }
        if anchors.contains(where: { $0.identifier == selectedPlane }) { selectedPlane = nil }
        if anchors.contains(where: { $0.identifier == calibrationAnchorID }) { calibrationAnchorID = nil }
        if patch != nil, selectedPlane == nil, calibrationAnchorID == nil {
            patch = nil; selectedPlane = nil
            exchange.update { $0.depth = nil; $0.depthRevision += 1; $0.selectedCalibration = nil }
            onMessage(epoch, "手动区域已丢失。重新点选，或恢复自动选面；灯位已保留。")
        }
    }
    func sessionWasInterrupted(_ session: ARSession) {
        guard !isClosed, !isPaused else { return }
        exchange.update { $0.lightingEnabled = false; $0.depth = nil; $0.depthRevision += 1 }
        onError(epoch, RelightError(code: "AR_INTERRUPTED", message: "AR was interrupted. Wait for tracking to recover."))
    }
    func sessionInterruptionEnded(_ session: ARSession) {
        guard !isClosed, !isPaused else { return }
        stableSince = nil
        exchange.update { $0.lightingEnabled = !restoreTimedOut && restoreStart == nil }
    }
    func session(_ session: ARSession, didFailWithError error: Error) {
        guard !isClosed else { return }
        exchange.update { $0.lightingEnabled = false; $0.depth = nil }
        onError(epoch, RelightError(code: "AR_FAILED", message: error.localizedDescription, recoverable: false))
    }
}
