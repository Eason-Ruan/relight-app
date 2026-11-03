import XCTest
@testable import RelightCore

final class RelightResourcesTests: XCTestCase {
    private func withBundle(_ body: (Bundle, URL) throws -> Void) throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension("bundle")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }
        let plist: [String: Any] = ["CFBundleIdentifier": "test.spatial-relight.resources", "CFBundlePackageType": "BNDL"]
        try PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0).write(to: root.appendingPathComponent("Info.plist"))
        let bundle = try XCTUnwrap(Bundle(url: root))
        try body(bundle, try XCTUnwrap(bundle.resourceURL))
    }

    func testCompiledModelInModelsDirectoryWinsOverRootSourcePackage() throws {
        try withBundle { bundle, root in
            let source = root.appendingPathComponent("DA3Small.mlpackage")
            let compiled = root.appendingPathComponent("Models/DA3Small.mlmodelc")
            try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
            try FileManager.default.createDirectory(at: compiled, withIntermediateDirectories: true)
            XCTAssertEqual(try RelightResources.modelURL(in: bundle), compiled)
        }
    }

    func testSourceModelFallbackAndExplicitMetallibStayInsideInjectedBundle() throws {
        try withBundle { bundle, root in
            let source = root.appendingPathComponent("Models/DA3Small.mlpackage")
            try FileManager.default.createDirectory(at: source, withIntermediateDirectories: true)
            let shader = root.appendingPathComponent("RelightShaders.metallib")
            try Data([0]).write(to: shader)
            XCTAssertEqual(try RelightResources.modelURL(in: bundle), source)
            XCTAssertEqual(try RelightResources.shaderLibraryURL(in: bundle), shader)
        }
    }

    func testMissingBundleResourcesAreExplicitErrors() throws {
        try withBundle { bundle, _ in
            XCTAssertThrowsError(try RelightResources.modelURL(in: bundle)) { error in
                XCTAssertTrue(error.localizedDescription.contains("DA3Small"))
            }
            XCTAssertThrowsError(try RelightResources.shaderLibraryURL(in: bundle)) { error in
                XCTAssertTrue(error.localizedDescription.contains("RelightShaders"))
            }
        }
    }
}
