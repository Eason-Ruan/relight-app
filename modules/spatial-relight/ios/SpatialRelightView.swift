import ARKit
import ExpoModulesCore
import MetalKit
import UIKit

/// UIKit owns display/touch callbacks; the runtime owns all camera, ML and GPU resources.
public final class SpatialRelightView: ExpoView {
    let onPreviewReady = EventDispatcher()
    let onViewError = EventDispatcher()
    let onSelectLight = EventDispatcher()
    let onAimComplete = EventDispatcher()
    private let metalView = MTKView(frame: .zero)
    private var planeCoaching: ARCoachingOverlayView?
    private var runtime: RelightRuntime?
    private var renderMode = "relight"
    private var relightLook = "classic"
    var interactionMode = "light" { didSet { if oldValue != interactionMode {gestureGeneration &+= 1; pendingDrag=nil; stopPhotoEdgeDrag();runtime?.endCylinderGesture();runtime?.cancelFreeGesture()} } }
    var placementKind = "point"
    private var activeLightId: String?
    private var pendingDrag: CGPoint?
    private var dragInFlight = false
    private var gestureGeneration: UInt64 = 0
    private var layoutGeneration: UInt64 = 0
    private var lastReadyRevision: UInt64 = 0
    private var aimInFlight = false
    private var placementInFlight = false
    private var photoDragAccepted = false
    private var photoEdgeLink: CADisplayLink?
    private var photoEdgeVelocity = CGPoint.zero
    private var photoEdgeOffset = CGPoint.zero
    private var photoDragTranslation = CGPoint.zero
    private var photoEdgeTimestamp: CFTimeInterval = 0

    public required init(appContext: AppContext? = nil) {
        super.init(appContext: appContext)
        backgroundColor = .black
        clipsToBounds = true
        metalView.autoResizeDrawable = false
        addSubview(metalView)
        metalView.addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        let drag = UIPanGestureRecognizer(target:self,action:#selector(dragged(_:)))
        drag.maximumNumberOfTouches = 1
        metalView.addGestureRecognizer(drag)
        metalView.addGestureRecognizer(UIPinchGestureRecognizer(target:self,action:#selector(pinched(_:))))
    }

    func bind(_ next: RelightRuntime) throws {
        if runtime !== next {
            runtime?.detach(metalView)
            removePlaneCoaching()
            runtime = next; gestureGeneration &+= 1; pendingDrag = nil
            lastReadyRevision = 0
        }
        if window != nil { try next.attach(metalView) }
        try next.setRenderMode(renderMode)
        try next.setRelightLook(relightLook)
        next.setActiveLight(activeLightId)
        updatePlaneCoaching()
        setNeedsLayout()
    }

    func setActiveLight(_ id: String?) {
        if activeLightId != id {gestureGeneration &+= 1; pendingDrag=nil; stopPhotoEdgeDrag();runtime?.endCylinderGesture();runtime?.cancelFreeGesture()}
        activeLightId = id
        runtime?.setActiveLight(id)
    }

    func setRelightLook(_ look: String) {
        relightLook = look
        do { try runtime?.setRelightLook(look) } catch { report(error) }
    }

    func setRenderMode(_ mode: String) {
        renderMode = mode
        do { try runtime?.setRenderMode(mode) } catch { report(error) }
        updatePlaneCoaching()
    }

    private func updatePlaneCoaching() {
        guard renderMode == "calibration", let runtime, runtime.sceneMode == "ar", !runtime.isReconstruct, runtime.currentState()["depthSource"] as? String != "sceneDepth", window != nil,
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
            layoutGeneration &+= 1; gestureGeneration &+= 1; pendingDrag = nil
            stopPhotoEdgeDrag()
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
        if runtime.sceneMode == "image" {
            let scale=960/max(bounds.width,bounds.height)
            metalView.drawableSize=CGSize(width:max(1,(bounds.width*scale).rounded()),height:max(1,(bounds.height*scale).rounded()))
        } else { metalView.drawableSize = orientation.isLandscape ? CGSize(width: 960, height: 720) : CGSize(width: 720, height: 960) }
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
        guard interactionMode != "none", !((runtime.isProductPhoto || runtime.isProductAR) && renderMode == "camera") else { return }
        let state = runtime.currentState()
        let point = gesture.location(in: metalView)
        if interactionMode == "template" {
            guard runtime.templateTool == "place" else {return}
            let context=runtime.currentContext(),revision=state["viewportRevision"] as? UInt64 ?? 0
            let normalized:[String:Any]=["x":point.x/bounds.width,"y":point.y/bounds.height]
            let displayedFrame=runtime.displayedGestureFrame
            Task { @MainActor [weak self] in
                do {_ = try await runtime.placeTemplateCylinder(context,point:normalized,viewportRevision:revision,displayedFrame:displayedFrame)}
                catch {self?.report(error)}
            }
            return
        }
        if runtime.isProductAR && interactionMode == "light" {
            if let id = runtime.referenceLight(at: point) {
                setActiveLight(id); onSelectLight(["lightId": id])
            }
            return
        }
        if interactionMode == "place" && (!runtime.isProductAR || placementInFlight) { return }
        if interactionMode == "aim" && aimInFlight { return }
        if runtime.sceneMode == "image" {
            if runtime.isProductPhoto && interactionMode == "light" {
                if let id = runtime.hitPhotoLight(at:point,viewport:bounds.size) {
                    setActiveLight(id); onSelectLight(["lightId":id])
                }
                return
            }
            guard let activeLightId,(state["lights"] as? [[String:Any]])?.contains(where: {$0["lightId"] as? String == activeLightId}) == true else {return}
        }
        let normalized: [String: Any] = ["x": point.x / bounds.width, "y": point.y / bounds.height]
        let context = runtime.currentContext()
        let revision = state["viewportRevision"] as? UInt64 ?? 0
        let mode = interactionMode,kind=placementKind
        let lights = state["lights"] as? [[String: Any]] ?? []
        let lightId = activeLightId ?? (mode == "place" ? nil : lights.first?["lightId"] as? String) ?? UUID().uuidString.lowercased()
        if mode == "place" {
            // React may still be displaying the placement prompt after the native commit.
            if lights.contains(where: { $0["lightId"] as? String == lightId }) || (activeLightId == nil && !lights.isEmpty) { return }
            placementInFlight = true
        }
        let generation=gestureGeneration
        if mode == "aim" { aimInFlight = true }
        let displayedFrame = runtime.displayedGestureFrame
        Task { @MainActor [weak self] in
            defer {
                if mode == "place" { self?.placementInFlight = false }
                if mode == "aim" { self?.aimInFlight = false }
            }
            do {
                if mode == "calibrate" {
                    _ = try await runtime.selectCalibration(context, point: normalized, viewportRevision: revision, source: "gesture")
                } else if mode == "light" || mode == "place" {
                    _ = try await runtime.placeOrMoveLight(context, lightId: lightId, point: normalized, viewportRevision: revision, kind: kind, source: "gesture", displayedFrame: displayedFrame)
                } else if mode == "aim" {
                    _ = try await runtime.aimLight(context, lightId: lightId, point: normalized, viewportRevision: revision, source: "gesture", displayedFrame: displayedFrame)
                    if let self, self.runtime === runtime, runtime.isProductPhoto || runtime.isProductAR,
                       self.gestureGeneration == generation, self.activeLightId == lightId {
                        self.interactionMode = "light"
                        self.onAimComplete(["lightId":lightId])
                    }
                } else { throw RelightError(code: "INVALID_INTERACTION", message: "Unknown interaction mode.") }
            } catch {
                runtime.emitError(error, context: context)
                if let self, self.runtime === runtime, self.window != nil { self.report(error) }
            }
        }
    }

    @objc private func dragged(_ gesture: UIPanGestureRecognizer) {
        guard !(runtime?.isProductPhoto == true && renderMode == "camera"), interactionMode != "none" else { return }
        if interactionMode == "template" {
            let delta=gesture.translation(in:metalView)
            handleCylinderGesture(gesture,translation:CGPoint(x:delta.x/max(1,bounds.width),y:delta.y/max(1,bounds.height)));return
        }
        if runtime?.isProductPhoto == true {
            if gesture.state == .began {
                stopPhotoEdgeDrag();photoEdgeOffset = .zero
                photoDragAccepted = activeLightId != nil && runtime?.hitPhotoLight(at:gesture.location(in:metalView),viewport:bounds.size) == activeLightId
            }
            guard photoDragAccepted else { return }
            let delta=gesture.translation(in:metalView),location=gesture.location(in:metalView)
            photoDragTranslation=CGPoint(x:delta.x/max(1,bounds.width),y:delta.y/max(1,bounds.height))
            func velocity(_ value:CGFloat,_ limit:CGFloat)->CGFloat {value<24 ? -0.35 : value>limit-24 ? 0.35:0}
            photoEdgeVelocity=CGPoint(x:velocity(location.x,bounds.width),y:velocity(location.y,bounds.height))
            handleFreeGesture(gesture,translation:CGPoint(x:photoDragTranslation.x+photoEdgeOffset.x,y:photoDragTranslation.y+photoEdgeOffset.y))
            if gesture.state == .began {let link=CADisplayLink(target:self,selector:#selector(advancePhotoEdgeDrag(_:)));link.add(to:.main,forMode:.common);photoEdgeLink=link}
            if [.ended,.cancelled,.failed].contains(gesture.state) {photoDragAccepted=false;stopPhotoEdgeDrag()}
            return
        }
        if runtime?.isReconstruct == true {
            guard bounds.width > 0, bounds.height > 0 else { return }
            if gesture.state == .began, runtime?.isProductAR == true, renderMode == "lightReference",
               let hit = runtime?.referenceLight(at: gesture.location(in: metalView)) {
                setActiveLight(hit)
                onSelectLight(["lightId": hit])
            }
            let delta = gesture.translation(in:metalView)
            handleFreeGesture(gesture,translation:CGPoint(x:delta.x/bounds.width,y:delta.y/bounds.height))
            return
        }
        guard runtime?.sceneMode == "image", interactionMode == "light", activeLightId != nil,
              bounds.width>0,bounds.height>0, [UIGestureRecognizer.State.began,.changed,.ended].contains(gesture.state) else { return }
        guard let runtime, let id=activeLightId,(runtime.currentState()["lights"] as? [[String:Any]])?.contains(where: {$0["lightId"] as? String == id}) == true else {return}
        pendingDrag = gesture.location(in:metalView)
        drainDrag()
    }
    private func stopPhotoEdgeDrag() {photoEdgeLink?.invalidate();photoEdgeLink=nil;photoEdgeTimestamp=0;photoEdgeVelocity = .zero}
    @objc private func advancePhotoEdgeDrag(_ link:CADisplayLink) {
        let dt=photoEdgeTimestamp>0 ? min(0.05,link.timestamp-photoEdgeTimestamp):0
        photoEdgeTimestamp=link.timestamp
        guard photoDragAccepted else {stopPhotoEdgeDrag();return}
        photoEdgeOffset.x += photoEdgeVelocity.x*dt;photoEdgeOffset.y += photoEdgeVelocity.y*dt
        runtime?.updateFreeGesture(translation:CGPoint(x:photoDragTranslation.x+photoEdgeOffset.x,y:photoDragTranslation.y+photoEdgeOffset.y))
    }
    @objc private func pinched(_ gesture: UIPinchGestureRecognizer) {
        if interactionMode == "template" {handleCylinderGesture(gesture,scale:gesture.scale);return}
        guard !(runtime?.isProductPhoto == true && renderMode == "camera"), runtime?.isReconstruct == true || runtime?.isProductPhoto == true else { return }
        handleFreeGesture(gesture,scale:gesture.scale)
    }
    private func handleCylinderGesture(_ gesture:UIGestureRecognizer,translation:CGPoint = .zero,scale:CGFloat = 1) {
        guard let runtime else{return}
        switch gesture.state {
        case .began: if runtime.beginCylinderGesture(at:gesture is UIPanGestureRecognizer ? gesture.location(in:metalView):nil){runtime.updateCylinderGesture(translation:translation,scale:scale)}
        case .changed:runtime.updateCylinderGesture(translation:translation,scale:scale)
        case .ended:runtime.updateCylinderGesture(translation:translation,scale:scale);runtime.endCylinderGesture()
        case .cancelled,.failed:runtime.endCylinderGesture()
        default:break
        }
    }
    private func handleFreeGesture(_ gesture: UIGestureRecognizer, translation: CGPoint = .zero, scale: CGFloat = 1) {
        guard let runtime, let id = activeLightId, interactionMode == "light" else { return }
        switch gesture.state {
        case .began:
            if runtime.beginFreeGesture(id:id) { runtime.updateFreeGesture(translation:translation,scale:scale) }
        case .changed: runtime.updateFreeGesture(translation:translation,scale:scale)
        case .ended:
            runtime.updateFreeGesture(translation:translation,scale:scale)
            Task { @MainActor [weak self] in
                do { try await runtime.endFreeGesture() }
                catch { self?.report(error) }
            }
        case .cancelled, .failed: runtime.cancelFreeGesture()
        default: break
        }
    }
    private func drainDrag() {
        guard !dragInFlight,let runtime,let id=activeLightId,let point=pendingDrag,window != nil else {return}
        pendingDrag=nil;dragInFlight=true
        let generation=gestureGeneration,context=runtime.currentContext()
        let revision=runtime.currentState()["viewportRevision"] as? UInt64 ?? 0
        let normalized:[String:Any]=["x":min(1,max(0,point.x/bounds.width)),"y":min(1,max(0,point.y/bounds.height))]
        Task { @MainActor [weak self,weak runtime] in
            guard let self,let runtime else {return}
            defer {self.dragInFlight=false;if self.gestureGeneration==generation {self.drainDrag()}}
            guard self.runtime === runtime,self.gestureGeneration==generation else {return}
            do {_ = try await runtime.placeOrMoveLight(context,lightId:id,point:normalized,viewportRevision:revision,kind:self.placementKind,source:"gesture")}
            catch {if self.runtime === runtime,self.gestureGeneration==generation {runtime.emitError(error,context:context)}}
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
