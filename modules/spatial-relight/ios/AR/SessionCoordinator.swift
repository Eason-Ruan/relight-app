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
    func setViewport(_ size: CGSize, orientation: UIInterfaceOrientation) async throws {
        try await perform {
            guard !self.isClosed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
            self.viewport = size; self.orientation = orientation
        }
    }
    func run(epoch: UInt64, map: ARWorldMap? = nil, light: LightState? = nil) async throws {
        try await run(epoch: epoch, map: map, lights: light.map { [$0] } ?? [])
    }
    func run(epoch: UInt64, map: ARWorldMap? = nil, lights: [LightState]) async throws {
        try await perform {
            guard !self.isClosed else { throw RelightError(code: "SESSION_CLOSED", message: "This scene is closed.") }
            self.epoch = epoch; self.isPaused = false; self.patch = nil; self.selectedPlane = nil
            self.footprintCache.removeAll()
            self.calibrationAnchorID = nil; self.lampAnchors.removeAll(); self.stableSince = nil; self.lastStatusTime = 0
            self.minimumFrameTime = ProcessInfo.processInfo.systemUptime
            self.restoreStart = map == nil ? nil : self.minimumFrameTime
            self.expectedLampNames = map == nil ? [] : Set(lights.map(\.anchorName))
            self.restoredLampNames.removeAll(); self.restoreTimedOut = false
            let configuration = ARWorldTrackingConfiguration()
            configuration.planeDetection = [.horizontal, .vertical]
            configuration.worldAlignment = .gravity; configuration.isLightEstimationEnabled = false
            configuration.videoHDRAllowed = false
            if let format = ARWorldTrackingConfiguration.supportedVideoFormats
                .filter({ $0.framesPerSecond >= 60 && $0.imageResolution.width >= 960 })
                .min(by: { $0.imageResolution.width * $0.imageResolution.height < $1.imageResolution.width * $1.imageResolution.height }) {
                configuration.videoFormat = format
            }
            configuration.initialWorldMap = map
            self.exchange.update {
                let revision = $0.depthRevision, mode = $0.mode, activeLightId = $0.activeLightId
                $0 = RenderState(mode: mode, epoch: epoch, depthRevision: revision)
                $0.activeLightId = activeLightId; $0.lights = lights; $0.lightingEnabled = map == nil
            }
            self.session.run(configuration, options: [.resetTracking, .removeExistingAnchors])
        }
    }
    func pause(epoch: UInt64) async throws {
        try await perform {
            self.isPaused = true; self.epoch = epoch; self.session.pause(); self.stableSince = nil
            self.exchange.update { $0.epoch = epoch; $0.frame = nil; $0.depth = nil; $0.lightingEnabled = false }
        }
    }
    func resume(epoch: UInt64) async throws {
        try await perform {
            guard !self.isClosed, let configuration = self.session.configuration else {
                throw RelightError(code: "NOT_STARTED", message: "Start the AR scene before resuming it.")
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
            self.exchange.update { $0.depth = nil; $0.depthRevision += 1 }
        }
    }
    func placeLight(at point: CGPoint, epoch: UInt64) async throws -> LightState {
        let existing = exchange.read().lights.first
        return try await placeLight(at: point, epoch: epoch,
                                    lightId: existing?.lightId ?? UUID().uuidString.lowercased(), kind: existing?.kind ?? "point")
    }
    func placeLight(at point: CGPoint, epoch: UInt64, lightId: String, kind: String) async throws -> LightState {
        try await perform {
            try self.requireActive(epoch)
            guard self.patch != nil else {
                throw RelightError(code: "CALIBRATION_REQUIRED", message: "请先点击桌面重新校准，再移动灯。")
            }
            guard self.restoreStart == nil, !self.restoreTimedOut,
                  let frame = self.session.currentFrame, case .normal = frame.camera.trackingState,
                  let hit = self.raycast(point) else {
                throw RelightError(code: "NO_PLANE", message: "Wait for normal tracking and tap a recognized plane to place the light.")
            }
            let current = self.exchange.read().lights
            let existing = current.first { $0.lightId == lightId }
            guard existing != nil || current.filter(\.enabled).count < 8 else {
                throw RelightError(code: "MAX_LIGHTS_EXCEEDED", message: "A scene supports up to eight enabled lights.")
            }
            var light = existing ?? LightState(basePosition: .zero)
            light.lightId = lightId
            if existing == nil { light.kind = kind }
            let p = hit.worldTransform.columns.3
            light.basePosition = SIMD3(p.x, p.y, p.z)
            if existing == nil, light.kind != "point" {
                light.orientationQuat = Self.orientation(toward: light.basePosition - light.worldPosition)
            }
            self.replaceLamp(light)
            return light
        }
    }
    func aimLight(at point: CGPoint, epoch: UInt64, lightId: String) async throws -> LightState {
        try await perform {
            try self.requireActive(epoch)
            guard self.restoreStart == nil, !self.restoreTimedOut,
                  let frame = self.session.currentFrame, case .normal = frame.camera.trackingState,
                  let hit = self.raycast(point) else {
                throw RelightError(code: "NO_PLANE", message: "Tap a recognized surface to aim this light.")
            }
            guard var light = self.exchange.read().lights.first(where: { $0.lightId == lightId }) else {
                throw RelightError(code: "LIGHT_NOT_FOUND", message: "The selected light no longer exists.")
            }
            let p = hit.worldTransform.columns.3
            let direction = SIMD3(p.x,p.y,p.z) - light.worldPosition
            guard simd_length_squared(direction) > 0.000001 else {
                throw RelightError(code: "INVALID_AIM", message: "Aim at a surface away from the light emitter.")
            }
            light.orientationQuat = Self.orientation(toward: direction)
            self.replaceLamp(light)
            return light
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
    func applyLights(_ lights: [LightState], epoch: UInt64) async throws {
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
            self.exchange.update { $0.lights = lights }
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
                    guard let frame = self.session.currentFrame, frame.worldMappingStatus == .mapped,
                          case .normal = frame.camera.trackingState, self.restoreStart == nil,
                          !self.restoreTimedOut else {
                        throw RelightError(code: "MAP_NOT_READY", message: "Continue scanning until normal tracking and a mapped scene are available.")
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
                onMessage(epoch, "Map and lights restored. Select an unobstructed plane to recalibrate depth.")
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
            trackingNormal: normal && restoreStart == nil && !restoreTimedOut, calibration: patch)
        if exchange.read().mode == .calibration {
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
            let mapping: String
            switch frame.worldMappingStatus {
            case .mapped: mapping = "mapped"
            case .extending: mapping = "extending"
            case .limited: mapping = "limited"
            default: mapping = "notAvailable"
            }
            onStatus(SessionStatus(epoch: epoch, tracking: restoreStart == nil ? tracking : "relocalizing", mapping: mapping,
                canSave: normal && frame.worldMappingStatus == .mapped && restoreStart == nil && !restoreTimedOut,
                restoring: restoreStart != nil, restoreTimedOut: restoreTimedOut, calibrationSelected: patch != nil))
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
            if let id = lampAnchors.first(where: { $0.value.identifier == anchor.identifier })?.key {
                lampAnchors.removeValue(forKey: id)
                if let name = anchor.name { restoredLampNames.remove(name) }
            }
        }
        if anchors.contains(where: { $0.identifier == selectedPlane }) { selectedPlane = nil }
        if anchors.contains(where: { $0.identifier == calibrationAnchorID }) { calibrationAnchorID = nil }
        if patch != nil, selectedPlane == nil, calibrationAnchorID == nil {
            patch = nil; selectedPlane = nil
            exchange.update { $0.depth = nil; $0.depthRevision += 1 }
            onMessage(epoch, "校准位置已丢失。请斜拍并点击桌面重新校准，灯位已保留。")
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
