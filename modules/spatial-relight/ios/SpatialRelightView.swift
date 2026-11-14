import ARKit
import ExpoModulesCore
import MetalKit
import UIKit

/// UIKit owns display/touch callbacks; the runtime owns all camera, ML and GPU resources.
public final class SpatialRelightView: ExpoView {
    let onPreviewReady = EventDispatcher()
    let onViewError = EventDispatcher()
    private let metalView = MTKView(frame: .zero)
    private var planeCoaching: ARCoachingOverlayView?
    private var runtime: RelightRuntime?
    private var renderMode = "relight"
    var interactionMode = "calibrate"
    private var layoutGeneration: UInt64 = 0
    private var lastReadyRevision: UInt64 = 0

    public required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        clipsToBounds = true
        metalView.autoResizeDrawable = false
        addSubview(metalView)
        metalView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
    }

    func bind(_ next: RelightRuntime) throws {
        if runtime !== next {
            runtime?.detach(metalView)
            removePlaneCoaching()
            runtime = next
            lastReadyRevision = 0
        }
        if window != nil { try next.attach(metalView) }
        try next.setRenderMode(renderMode)
        updatePlaneCoaching()
        setNeedsLayout()
    }

    func setRenderMode(_ mode: String) {
        renderMode = mode
        do { try runtime?.setRenderMode(mode) } catch { report(error) }
        updatePlaneCoaching()
    }

    private func updatePlaneCoaching() {
        guard renderMode == "calibration", let runtime, window != nil,
              ARWorldTrackingConfiguration.isSupported else {
            removePlaneCoaching()
            return
        }
        guard planeCoaching == nil else { return }
        let overlay = ARCoachingOverlayView(frame: bounds)
        overlay.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        overlay.isUserInteractionEnabled = false
        overlay.goal = .anyPlane
        overlay.activatesAutomatically = true
        runtime.connectPlaneCoaching(overlay)
        addSubview(overlay)
        planeCoaching = overlay
    }

    private func removePlaneCoaching() {
        planeCoaching?.session = nil
        planeCoaching?.removeFromSuperview()
        planeCoaching = nil
    }

    public override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil {
            layoutGeneration &+= 1
            runtime?.detach(metalView)
            lastReadyRevision = 0
        } else {
            do { try runtime?.attach(metalView); setNeedsLayout() } catch { report(error) }
        }
        updatePlaneCoaching()
    }

    public override func layoutSubviews() {
        super.layoutSubviews()
        metalView.frame = bounds
        guard window != nil, bounds.width > 0, bounds.height > 0, let runtime else { return }
        let orientation = window?.windowScene?.effectiveGeometry.interfaceOrientation ?? .portrait
        metalView.drawableSize = orientation.isLandscape ? CGSize(width: 960, height: 720) : CGSize(width: 720, height: 960)
        layoutGeneration &+= 1
        let generation = layoutGeneration, size = bounds.size
        Task { @MainActor [weak self, weak runtime] in
            guard let self, let runtime else { return }
            guard self.runtime === runtime, self.window != nil, self.layoutGeneration == generation else { return }
            do {
                let state = try await runtime.setViewport(size: size, orientation: orientation, owner: self.metalView)
                guard self.runtime === runtime, self.window != nil, self.layoutGeneration == generation,
                      let revision = state["viewportRevision"] as? UInt64, revision != self.lastReadyRevision else { return }
                self.lastReadyRevision = revision
                self.onPreviewReady(["sessionId": runtime.sessionId, "viewportRevision": revision])
            } catch { if self.runtime === runtime { self.report(error) } }
        }
    }

    @objc private func tapped(_ gesture: UITapGestureRecognizer) {
        guard gesture.state == .ended, let runtime, bounds.width > 0, bounds.height > 0 else { return }
        let point = gesture.location(in: metalView)
        let normalized: [String: Any] = ["x": point.x / bounds.width, "y": point.y / bounds.height]
        let state = runtime.currentState(), context = runtime.currentContext()
        let revision = state["viewportRevision"] as? UInt64 ?? 0
        let lightId = (state["lights"] as? [[String: Any]])?.first?["lightId"] as? String ?? UUID().uuidString.lowercased()
        let mode = interactionMode
        Task { @MainActor [weak self] in
            do {
                if mode == "calibrate" {
                    _ = try await runtime.selectCalibration(context, point: normalized, viewportRevision: revision, source: "gesture")
                } else if mode == "light" {
                    _ = try await runtime.placeOrMoveLight(context, lightId: lightId, point: normalized, viewportRevision: revision, source: "gesture")
                } else { throw RelightError(code: "INVALID_INTERACTION", message: "Unknown interaction mode.") }
            } catch {
                runtime.emitError(error, context: context)
                if let self, self.runtime === runtime, self.window != nil { self.report(error) }
            }
        }
    }

    func report(_ error: Error) {
        let native = error as? RelightError ?? RelightError(code: "VIEW_ERROR", message: error.localizedDescription)
        var payload = native.dictionary
        if let runtime {
            payload["sessionId"] = runtime.sessionId
            payload["sceneEpoch"] = runtime.versions.sceneEpoch
        }
        onViewError(payload)
    }
}
