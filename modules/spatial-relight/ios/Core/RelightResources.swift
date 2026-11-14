import Foundation

/// Resources are supplied by the native module's resource bundle, never the host app bundle.
enum RelightResources {
    static func modelURL(in bundle: Bundle, model: DepthModelKind) throws -> URL {
        try find(name: model.resourceName, extensions: ["mlmodelc", "mlpackage"], subdirectory: "Models", in: bundle)
    }

    static func shaderLibraryURL(in bundle: Bundle) throws -> URL {
        try find(name: "RelightShaders", extensions: ["metallib"], subdirectory: nil, in: bundle)
    }

    private static func find(name: String, extensions: [String], subdirectory: String?, in bundle: Bundle) throws -> URL {
        guard let root = bundle.resourceURL else { throw MissingResource(name: name) }
        let roots = [root] + (subdirectory.map { [root.appendingPathComponent($0, isDirectory: true)] } ?? [])
        // Prefer the build-time compiled Core ML model even when a source package is also present.
        for ext in extensions {
            for directory in roots {
                let candidate = directory.appendingPathComponent(name).appendingPathExtension(ext)
                if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            }
        }
        throw MissingResource(name: name)
    }

    struct MissingResource: LocalizedError {
        let name: String
        var errorDescription: String? { "SpatialRelightResources.bundle is missing \(name)." }
    }
}
