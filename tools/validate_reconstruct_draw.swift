// Production renderer integration check on a real offscreen MTKView/drawable.
// Compile with ios/Core/*.swift, Rendering/{CameraModelMapping,ReconstructMetal}.swift
// and a test-only ReconstructGPUFence definition; pass a resources .bundle path.
import Foundation
import MetalKit
import CoreVideo
import simd

struct DrawCheckFailure: Error { let message: String }
struct ReconstructGPUFence { let event: MTLSharedEvent; let value: UInt64 }
@main
struct ValidateReconstructDraw {
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count == 2,
              let bundle = Bundle(path: CommandLine.arguments[1]), let device = MTLCreateSystemDefaultDevice() else {
            throw DrawCheckFailure(message: "usage: validate_reconstruct_draw RESOURCES.bundle")
        }
        let renderer = try ReconstructMetal(device: device, resourceBundle: bundle)
        let view = MTKView(frame: CGRect(x: 0, y: 0, width: 32, height: 24), device: device)
        view.isPaused = true; view.enableSetNeedsDisplay = false
        view.colorPixelFormat = .bgra8Unorm; view.depthStencilPixelFormat = .invalid
        view.drawableSize = CGSize(width: 32, height: 24)
        var image: CVPixelBuffer?
        let attrs = [kCVPixelBufferMetalCompatibilityKey: true, kCVPixelBufferIOSurfacePropertiesKey: [:] as [String: Any]] as CFDictionary
        guard CVPixelBufferCreate(kCFAllocatorDefault, 32, 24, kCVPixelFormatType_32BGRA, attrs, &image) == kCVReturnSuccess,
              let image else { throw DrawCheckFailure(message: "pixel buffer unavailable") }
        CVPixelBufferLockBaseAddress(image, [])
        memset(CVPixelBufferGetBaseAddress(image), 127, CVPixelBufferGetDataSize(image))
        CVPixelBufferUnlockBaseAddress(image, [])
        func packet(_ id: UInt64) -> FramePacket {
            let g = FrameGeometry(id: id, timestamp: CACurrentMediaTime(), epoch: 1, imageWidth: 32, imageHeight: 24,
                                  intrinsics: matrix_identity_float3x3, cameraToWorld: matrix_identity_float4x4)
            return FramePacket(geometry: g, image: image, displayTransform: .identity,
                               projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        }
        let first = packet(1)
        var state = RenderState(); state.frame = first; state.epoch = 1
        var lamp = LightState(basePosition: SIMD3(0, 0, -0.8)); lamp.height = 0; lamp.lightId = "fixture"
        state.lights = [lamp]
        let viewport = CGSize(width: 32, height: 24)
        func count() -> UInt64 { renderer.diagnostics["displaySubmissionCount"] ?? 0 }
        func draw(_ timing: String = "matched", bulbs: Bool = false) -> FramePacket? {
            renderer.draw(in: view, state: state, timing: timing, showBulbs: bulbs, viewport: viewport)
        }
        func require(_ yes: Bool, _ message: String) throws { if !yes { throw DrawCheckFailure(message: message) } }
        try require(draw() != nil, "Offscreen drawable unavailable: first camera pass did not submit")
        await renderer.drain(); view.releaseDrawables()
        try require(count() == 1 && draw() == nil && count() == 1, "Unchanged camera pass reran")
        let descriptor = MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .r32Float, width: 32, height: 24, mipmapped: false)
        descriptor.storageMode = .shared; descriptor.usage = .shaderRead
        let raw = device.makeTexture(descriptor: descriptor)!
        let depth = (0..<32*24).map { Float($0 % 32) / 31 }
        depth.withUnsafeBytes { raw.replace(region: MTLRegionMake2D(0, 0, 32, 24), mipmapLevel: 0, withBytes: $0.baseAddress!, bytesPerRow: 32 * 4) }
        func submit() async throws {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                renderer.submitTexture(raw, frame: first, modelToImage: matrix_identity_float3x3,
                                       validModelRect: CGRect(x: -0.5, y: -0.5, width: 32, height: 24), generation: 0) {
                    continuation.resume(with: $0)
                }
            }
        }
        try await submit()
        try require(draw() != nil && count() == 2, "Camera-only to same-frame first depth was suppressed")
        await renderer.drain(); view.releaseDrawables()
        state.frame = packet(2)
        try require(draw() == nil && count() == 2, "Matched mode redrew on unrelated newer RGB")
        try require(draw("live") != nil && count() == 3, "Live mode ignored a newer RGB frame")
        await renderer.drain(); view.releaseDrawables()
        try require(draw("live") == nil && count() == 3, "Unchanged live frame reran")
        state.lights[0].intensity = 1.8
        try require(draw("live") != nil && count() == 4, "Lamp edit was suppressed")
        await renderer.drain(); view.releaseDrawables()
        try require(draw("live", bulbs: true) != nil && count() == 5, "Bulb setting edit was suppressed")
        await renderer.drain(); view.releaseDrawables()
        state.mode = .normals
        try require(draw("live", bulbs: true) != nil && count() == 6, "Preview mode edit was suppressed")
        await renderer.drain(); view.releaseDrawables()
        try await submit()
        try require(draw("live", bulbs: true) != nil && count() == 7, "New same-frame surface result was suppressed")
        await renderer.drain(); view.releaseDrawables()
        renderer.invalidateDraw()
        try require(draw("live", bulbs: true) != nil && count() == 8, "Lifecycle invalidation did not redraw")
        await renderer.drain(); view.releaseDrawables()
        state.ambientExposure = 1.2
        try require(draw("live", bulbs: true) != nil && count() == 9, "Ambient setting edit was suppressed")
        await renderer.drain(); view.releaseDrawables()
        try require(draw("live", bulbs: true) == nil && count() == 9, "Unchanged ambient reran")
        print("PASS: real drawable camera→first depth; matched/live cache; lamp/bulb/ambient/preview/surface/lifecycle changes; submissions=9")

        let producer = device.makeSharedEvent()!, firstRelease = device.makeSharedEvent()!, dropRelease = device.makeSharedEvent()!
        func submission(_ frame: FramePacket, generation: UInt64, wait: UInt64, release: MTLSharedEvent) -> AsyncStream<Result<Void, Error>> {
            AsyncStream { continuation in
                renderer.submitTexture(raw, frame: frame, modelToImage: matrix_identity_float3x3,
                                       validModelRect: CGRect(x: -0.5, y: -0.5, width: 32, height: 24), generation: generation,
                                       waits: [ReconstructGPUFence(event: producer, value: wait)],
                                       release: ReconstructGPUFence(event: release, value: 1)) {
                    continuation.yield($0); continuation.finish()
                }
            }
        }
        // Hold the first consumer behind a real GPU wait, so the second request
        // deterministically takes the busy path rather than racing a fast GPU.
        let active = submission(first, generation: 0, wait: 1, release: firstRelease)
        let dropped = submission(packet(2), generation: 0, wait: 1, release: dropRelease)
        try require(firstRelease.signaledValue == 0 && dropRelease.signaledValue == 0,
                    "A producer output was released before its GPU dependency")
        producer.signaledValue = 1 // Test-only producer completion, input bytes were written above.
        var activeIterator = active.makeAsyncIterator(), droppedIterator = dropped.makeAsyncIterator()
        try await activeIterator.next()!.get()
        guard case .failure(let busy) = await droppedIterator.next()! else { throw DrawCheckFailure(message: "Expected bounded busy drop") }
        let busyError = busy as NSError
        try require(busyError.domain == "Relight.ReconstructMetal.Stage" && busyError.code == 2 &&
                    busyError.userInfo["ReconstructRecoverableDrop"] as? Bool == true,
                    "Busy drop lost its recoverable marker/domain/code")
        try require(busyError.localizedDescription.contains("stage=accept depth submission") && busyError.localizedDescription.contains("frame=2") &&
                    (busyError.userInfo[NSUnderlyingErrorKey] as? NSError)?.domain == "Relight.ReconstructMetal",
                    "Busy drop lost its stage/frame or underlying NSError")
        try require(firstRelease.signaledValue == 1 && dropRelease.signaledValue == 1, "Dropped output release fence was not GPU-signalled")
        renderer.reset(generation: 7)
        let staleRelease = device.makeSharedEvent()!
        let stale = submission(packet(3), generation: 0, wait: 2, release: staleRelease)
        try require(staleRelease.signaledValue == 0, "Stale output released before producer completion")
        producer.signaledValue = 2
        var staleIterator = stale.makeAsyncIterator()
        guard case .failure(let staleError) = await staleIterator.next()! else { throw DrawCheckFailure(message: "Expected stale drop") }
        try require((staleError as NSError).code == 3 && (staleError as NSError).userInfo["ReconstructRecoverableDrop"] as? Bool == true && staleRelease.signaledValue == 1,
                    "Stale output lost its safe release/recoverable classification")
        let invalidTexture = device.makeTexture(descriptor: MTLTextureDescriptor.texture2DDescriptor(pixelFormat: .rgba16Float, width: 32, height: 24, mipmapped: false))!
        let invalidRelease = device.makeSharedEvent()!
        let invalid = AsyncStream<Result<Void, Error>> { continuation in
            renderer.submitTexture(invalidTexture, frame: packet(4), modelToImage: matrix_identity_float3x3,
                                   validModelRect: CGRect(x: -0.5, y: -0.5, width: 32, height: 24), generation: 7,
                                   waits: [ReconstructGPUFence(event: producer, value: 2)],
                                   release: ReconstructGPUFence(event: invalidRelease, value: 1)) {
                continuation.yield($0); continuation.finish()
            }
        }
        var invalidIterator = invalid.makeAsyncIterator()
        guard case .failure(let invalidError) = await invalidIterator.next()! else { throw DrawCheckFailure(message: "Expected unsupported depth format error") }
        try require((invalidError as NSError).code == 7 && (invalidError as NSError).userInfo["ReconstructRecoverableDrop"] as? Bool == false &&
                    invalidError.localizedDescription.contains("stage=validate raw texture") && invalidRelease.signaledValue == 1,
                    "Fatal format error was hidden, treated as busy, or released unsafely")
        print("PASS: actual GPU busy/stale rejection waits, GPU release signals, contextual NSError stage/frame/domain/code, recoverable classification")
        renderer.reset(generation: 8)
        var photo = packet(5); photo.imageMode = true; photo.reconstructImageKey = "fixture-content|fixture-model|reconstruct-v2-surface-v1"
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            renderer.submitTexture(raw, frame: photo, modelToImage: matrix_identity_float3x3,
                validModelRect: CGRect(x: -0.5, y: -0.5, width: 32, height: 24), generation: 8) {
                continuation.resume(with: $0)
            }
        }
        let nearLeft = await renderer.imageSurfaceZ(at: SIMD2(0.2, 0.5), epoch: 1)
        let nearRight = await renderer.imageSurfaceZ(at: SIMD2(0.8, 0.5), epoch: 1)
        try require(nearLeft != nil && nearRight != nil && nearLeft! < nearRight!, "Explicit photo aim did not sample the reconstructed surface")
        let wrongEpoch = await renderer.imageSurfaceZ(at: SIMD2(0.5, 0.5), epoch: 2)
        try require(wrongEpoch == nil, "Photo aim accepted a stale epoch")
        let computations = renderer.diagnostics["postprocessSubmissionCount"]
        var photoState = RenderState(); photoState.frame = photo; photoState.epoch = 1
        photoState.mode = .relight; photoState.lightingEnabled = true
        var photoLamp = LightState(basePosition: .zero); photoLamp.space = "imageUV"; photoLamp.lightId = "photo"; photoLamp.kind = "area"
        photoState.lights = [photoLamp]
        view.frame.size = CGSize(width: 24, height: 48); view.drawableSize = CGSize(width: 24, height: 48)
        let photoViewport = view.frame.size
        let fit = ImageGeometry.displayTransform(imageSize: CGSize(width: 32, height: 24), viewport: photoViewport)
        photo = FramePacket(reconstructImageKey: photo.reconstructImageKey, geometry: photo.geometry, image: image,
            displayTransform: fit, projection: matrix_identity_float4x4, trackingNormal: true, calibration: nil)
        photo.imageMode = true; photoState.frame = photo
        renderer.invalidateDraw()
        try require(renderer.draw(in: view, state: photoState, timing: "matched", showBulbs: true, viewport: photoViewport) != nil,
                    "Static BGRA photo failed after a viewport transform change")
        await renderer.drain(); view.releaseDrawables()
        try require(renderer.diagnostics["postprocessSubmissionCount"] == computations,
                    "Photo viewport change reran reconstruction")
        let beforeAppearance = count()
        for exposure: Float in [0, 0.5, 1.2] {
            photoState.ambientExposure = exposure
            try require(renderer.draw(in: view, state: photoState, timing: "matched", showBulbs: true, viewport: photoViewport) != nil,
                        "Ambient-only change did not invalidate the draw cache")
            await renderer.drain(); view.releaseDrawables()
            let submitted = count()
            try require(renderer.draw(in: view, state: photoState, timing: "matched", showBulbs: true, viewport: photoViewport) == nil && count() == submitted,
                        "Unchanged ambient caused duplicate drawing")
        }
        try require(count() == beforeAppearance + 3 && renderer.diagnostics["postprocessSubmissionCount"] == computations,
                    "Ambient changed reconstruction work instead of display work")
        print("PASS: ambient 0/0.50/1.20 invalidates display exactly once without depth reconstruction")
        try await validatePhotoExport(renderer, state: photoState, image: image)
        renderer.reset(generation: 9)
        let afterReset = await renderer.imageSurfaceZ(at: SIMD2(0.5, 0.5), epoch: 1)
        try require(afterReset == nil, "Aim retained a surface after generation reset")
        print("PASS: static BGRA photo, aspect-fit viewport update without reconstruction, single-texel actual surface aim, stale epoch/generation rejection")
        try await validateARBulbScale(renderer, view:view, image:image, raw:raw)
    }

    @MainActor static func validateARBulbScale(_ renderer: ReconstructMetal, view: MTKView,
                                             image: CVPixelBuffer, raw: MTLTexture) async throws {
        func require(_ value: Bool, _ message: String) throws { if !value { throw DrawCheckFailure(message:message) } }
        renderer.reset(generation:10)
        let geometry = FrameGeometry(id:17,timestamp:CACurrentMediaTime(),epoch:1,imageWidth:32,imageHeight:24,
            intrinsics:simd_float3x3(columns:(SIMD3(32,0,0),SIMD3(0,24,0),SIMD3(16,12,1))),cameraToWorld:matrix_identity_float4x4)
        var source = FramePacket(geometry:geometry,image:image,displayTransform:.identity,
            projection:matrix_identity_float4x4,trackingNormal:true,calibration:nil)
        source.productReconstructAR = true
        // A known inverse-depth ramp anchored to the exact texels of the raw
        // fixture. Duplicate world points test the per-image-cell sample bound.
        for row in 0..<8 { for column in 0..<8 {
            let x = column*4+2, y = row*3+1
            let depth: Float = 1/(0.3+1.5*Float(x)/31)
            let world = SIMD3((Float(x)+0.5-16)/32*depth,-(Float(y)+0.5-12)/24*depth,-depth)
            source.reconstructFeaturePoints += [world,world]
        } }
        let before = renderer.diagnostics
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void,Error>) in
            renderer.submitTexture(raw,frame:source,modelToImage:matrix_identity_float3x3,
                validModelRect:CGRect(x:-0.5,y:-0.5,width:32,height:24),generation:10) {
                continuation.resume(with:$0)
            }
        }
        let accepted = renderer.diagnostics
        let sampled = (accepted["bulbDepthSurfaceSampleCount"] ?? 0)-(before["bulbDepthSurfaceSampleCount"] ?? 0)
        let bytes = (accepted["bulbDepthSurfaceReadbackBytes"] ?? 0)-(before["bulbDepthSurfaceReadbackBytes"] ?? 0)
        try require(sampled == 64 && bytes == 512,"Sparse world feature gather was missing, repeated, or exceeded its 512-byte pixel bound")
        try require(accepted["bulbDepthSourceFrameID"] == 17 && accepted["bulbDepthFitAvailable"] == 1 &&
            (accepted["bulbDepthInlierCount"] ?? 0) >= 45,"Same-source GPU texels failed the robust inverse-depth fit")
        var state = RenderState(); state.frame = source; state.epoch = 1; state.productPreview = true; state.showBulbs = true
        var lamp = LightState(basePosition:SIMD3(0,0,-1)); lamp.height = 0; lamp.lightId = "ar-bulb-scale"
        state.lights = [lamp]
        view.frame.size = CGSize(width:32,height:24); view.drawableSize = view.frame.size
        for distance: Float in [1,0.5,2] {
            state.lights[0].basePosition.z = -distance
            try require(renderer.draw(in:view,state:state,timing:"matched",showBulbs:true,viewport:view.frame.size) != nil,
                "Default or pinched AR bulb did not submit its independent visibility depth")
            await renderer.drain(); view.releaseDrawables()
            try require(renderer.draw(in:view,state:state,timing:"matched",showBulbs:true,viewport:view.frame.size) == nil,
                "Unchanged AR bulb placement redrew")
        }
        let redrawn = renderer.diagnostics
        try require(redrawn["postprocessSubmissionCount"] == accepted["postprocessSubmissionCount"] &&
            redrawn["bulbDepthSurfaceReadbackBytes"] == accepted["bulbDepthSurfaceReadbackBytes"],
            "Default/pinch display redraw reran surface reconstruction or feature gather")
        try require((accepted["bulbDepthRangeReadbackBytes"] ?? 0)-(before["bulbDepthRangeReadbackBytes"] ?? 0) == 8,
            "Sparse fit hold did not read exactly eight normalization metadata bytes")
        print("PASS: 64 same-source AR world anchors → real GPU surface blit → robust fit; source=17, pixelReadback=512B + rangeMetadata=8B; 1m/0.5m/2m display redraws add 0 gather bytes")
        func next(_ id: UInt64, time: Double, pose: simd_float4x4 = matrix_identity_float4x4,
                  points: [SIMD3<Float>] = []) -> FramePacket {
            let geometry = FrameGeometry(id:id,timestamp:source.geometry.timestamp+time,epoch:1,imageWidth:32,imageHeight:24,
                intrinsics:source.geometry.intrinsics,cameraToWorld:pose)
            var result = FramePacket(geometry:geometry,image:image,displayTransform:.identity,
                projection:matrix_identity_float4x4,trackingNormal:true,calibration:nil)
            result.productReconstructAR = true; result.reconstructFeaturePoints = points
            return result
        }
        func submit(_ frame: FramePacket, generation: UInt64 = 10) async throws {
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void,Error>) in
                renderer.submitTexture(raw,frame:frame,modelToImage:matrix_identity_float3x3,
                    validModelRect:CGRect(x:-0.5,y:-0.5,width:32,height:24),generation:generation) {
                    continuation.resume(with:$0)
                }
            }
        }
        try await submit(next(18,time:0.1))
        try require(renderer.diagnostics["bulbDepthFitHeld"] == 1 && renderer.diagnostics["bulbDepthFitAvailable"] == 1 &&
            renderer.diagnostics["bulbDepthFitEvidenceFrameID"] == 17 && renderer.diagnostics["bulbDepthSourceFrameID"] == 18 &&
            renderer.diagnostics["bulbDepthSurfaceReadbackBytes"] == accepted["bulbDepthSurfaceReadbackBytes"],
            "Brief feature dropout jumped to fallback or copied more pixels")
        let turned = simd_float4x4(simd_quatf(angle:4*Float.pi/180,axis:SIMD3(0,1,0)))
        try await submit(next(19,time:0.15,pose:turned))
        try require(renderer.diagnostics["bulbDepthFitHeld"] == 0 && renderer.diagnostics["bulbDepthFitAvailable"] == 0,
            "Turning retained a fit from a different view")
        try await submit(next(20,time:0.16,points:source.reconstructFeaturePoints))
        try require(renderer.diagnostics["bulbDepthFitAvailable"] == 1,"Trustworthy scale did not recover after turning")
        try await submit(next(21,time:0.4))
        try require(renderer.diagnostics["bulbDepthFitHeld"] == 0 && renderer.diagnostics["bulbDepthFitAvailable"] == 0,
            "Expired feature evidence retained an old fitted scale")
        try await submit(next(22,time:0.41,points:source.reconstructFeaturePoints))
        try require(renderer.diagnostics["bulbDepthFitAvailable"] == 1,"Fresh source frame did not restore fitted scale")
        renderer.reset(generation:11)
        try await submit(next(23,time:0.42),generation:11)
        try require(renderer.diagnostics["bulbDepthFitHeld"] == 0 && renderer.diagnostics["bulbDepthFitAvailable"] == 0,
            "A reopened renderer reused scale from the previous generation")
        print("PASS: real GPU normalization metadata gates a 0.1s no-pixel hold; 4° turn, 0.24s expiry and generation reopen reject the old fit")
    }

    @MainActor static func validatePhotoExport(_ renderer: ReconstructMetal, state: RenderState, image: CVPixelBuffer) async throws {
        let size = SIMD2(CVPixelBufferGetWidth(image), CVPixelBufferGetHeight(image))
        let whole = CGRect(x: 0, y: 0, width: size.x, height: size.y)
        let fullUV = SIMD4<Float>(0, 0, 1, 1)
        var preview = state
        preview.imageMode = true
        preview.productPreview = true
        preview.ambientExposure = 0.45
        func draw(_ rect: CGRect) async throws -> Data {
            try await renderer.renderPhotoTile(state: preview, outputSize: size, tile: rect, colorImage: image, cameraRect: fullUV)
        }
        let lit = try await draw(whole)
        for display: BulbDisplayMode in [.body, .outline, .hidden] {
            preview.bulbDisplayMode = display
            for view: RenderMode in [.relight, .camera, .lightReference] {
                preview.mode = view
                guard try await draw(whole) == lit else { throw DrawCheckFailure(message: "Editor view or bulb mode leaked into export") }
            }
        }
        // Non-divisor tile sizes exercise partial bottom and right edges, including shadows cast across a seam.
        var maxChannelDelta = 0
        for y in stride(from: 0, to: size.y, by: 11) {
            for x in stride(from: 0, to: size.x, by: 13) {
                let w = min(13, size.x - x), h = min(11, size.y - y)
                let pixels = try await draw(CGRect(x: x, y: y, width: w, height: h))
                for row in 0..<h {
                    for i in 0..<(w * 4) {
                        let reference = lit[((y + row) * size.x + x) * 4 + i]
                        maxChannelDelta = max(maxChannelDelta, abs(Int(pixels[row * w * 4 + i]) - Int(reference)))
                    }
                }
            }
        }
        guard maxChannelDelta <= 2 else { throw DrawCheckFailure(message: "Offscreen tile seam: channel delta \(maxChannelDelta)") }
        preview.lights[0].enabled = false
        guard try await draw(whole) != lit else { throw DrawCheckFailure(message: "Turning off the real lamp did not change the file pixels") }
        print("PASS: export preserves real relight independently of editor view/bulbs; tiled max channel delta \(maxChannelDelta)")
    }
}
