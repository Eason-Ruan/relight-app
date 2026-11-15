// swift-tools-version: 5.10
import PackageDescription

let package = Package(
    name: "RelightCore",
    platforms: [.macOS(.v14), .iOS("26.0")],
    products: [.library(name: "RelightCore", targets: ["RelightCore"])],
    targets: [
        .target(name: "RelightCore", path: "ios",
                exclude: ["AR", "Runtime/RelightRuntime.swift", "Runtime/RelightRegistry.swift", "Runtime/DepthARTValidation.swift", "Storage/SceneStore.swift", "Resources", "SpatialRelightModule.swift", "SpatialRelightView.swift", "SpatialRelight.podspec",
                          "Rendering/RelightRenderer.swift", "Rendering/GPUPassProbe.swift", "Rendering/RelightShaders.metal"],
                sources: ["Core", "Inference/DA3Engine.swift", "Inference/DepthARTBridge.swift", "Rendering/CameraModelMapping.swift",
                          "Runtime/RuntimeContracts.swift", "Storage/ImmutableSceneArchives.swift"]),
        .testTarget(name: "RelightCoreTests", dependencies: ["RelightCore"], path: "Tests/RelightCoreTests")
    ]
)
