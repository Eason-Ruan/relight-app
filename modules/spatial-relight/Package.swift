// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "RelightCore",
    platforms: [.macOS(.v14), .iOS("18.0")],
    products: [.library(name: "RelightCore", targets: ["RelightCore"])],
    targets: [
        .target(name: "RelightCore", path: "ios",
                exclude: ["AR", "Runtime/RelightRuntime.swift", "Runtime/RelightRegistry.swift", "Runtime/DepthARTValidation.swift", "Runtime/ReconstructSession.swift", "Runtime/ReconstructBenchmark.swift",
                          "Runtime/ReconstructBenchmarkMetrics.swift", "Runtime/ReconstructBenchmarkReplay.swift",
                          "Inference/ReconstructV2.swift", "Rendering/ReconstructMetal.swift", "Storage/SceneStore.swift", "Resources", "SpatialRelightModule.swift", "SpatialRelightView.swift", "SpatialRelight.podspec",
                          "Rendering/RelightRenderer.swift", "Rendering/GPUPassProbe.swift", "Rendering/RelightShaders.metal"],
                sources: ["Core", "Inference/DA3Engine.swift", "Inference/DepthARTBridge.swift", "Inference/ReconstructBridge.swift", "Rendering/CameraModelMapping.swift", "Rendering/LiveMediaCapture.swift",
                          "Runtime/RuntimeContracts.swift", "Storage/ImmutableSceneArchives.swift"]),
        .testTarget(name: "RelightCoreTests", dependencies: ["RelightCore"], path: "Tests/RelightCoreTests")
    ]
)
