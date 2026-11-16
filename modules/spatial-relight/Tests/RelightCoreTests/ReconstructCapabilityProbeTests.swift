import XCTest
import Metal
@testable import RelightCore

final class ReconstructCapabilityProbeTests:XCTestCase {
    private func fixture(_ body:(URL,URL)throws->Void)throws {
        let root=FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString,isDirectory:true)
        let resources=root.appendingPathComponent("native",isDirectory:true),models=root.appendingPathComponent("DepthART",isDirectory:true)
        try FileManager.default.createDirectory(at:resources,withIntermediateDirectories:true)
        try FileManager.default.createDirectory(at:models,withIntermediateDirectories:true)
        defer{try? FileManager.default.removeItem(at:root)}
        try body(resources,models)
    }
    private var supported:ReconstructCapabilityProbe.DeviceEvidence {
        var value=ReconstructCapabilityProbe.DeviceEvidence()
        value.metal=true;value.cameraIOSurface=true;value.halfCompilation=true;value.surfaceStorage=true
        value.r32IOSurface=true;value.sharedEvent=true;value.halfImageBacking=true;value.reconstructShaders=true
        return value
    }
    private func depthART(_ model:DepthModelKind,root:URL,layout:String="hwc4")throws {
        let value:[String:Any]=["schema":"depthart.bundle.v1","model":model.resourceName.replacingOccurrences(of:"-balanced",with:""),
            "output":["tensorId":"output"],"tensors":[["id":"output","dtype":"f32","layout":layout,"shape":[1,1,448,448]]],
            "weightSections":[["byteOffset":0,"byteLength":16]]]
        let json=try JSONSerialization.data(withJSONObject:value)
        var header=Data(repeating:0,count:48)
        header.replaceSubrange(0..<8,with:Array("DARTBND\0".utf8))
        for(offset,value)in[(8,UInt32(1)),(24,UInt32(json.count))]{var little=value.littleEndian;withUnsafeBytes(of:&little){header.replaceSubrange(offset..<offset+4,with:$0)}}
        var file=header;file.append(json)
        file.append(Data(repeating:0,count:((file.count+255)/256)*256-file.count+16))
        try file.write(to:root.appendingPathComponent(model.resourceName).appendingPathExtension("depthart"))
    }
    private func v2(root:URL,manifest:Bool=true)throws {
        let compiled=root.appendingPathComponent("DepthAnythingV2SmallF16.mlmodelc",isDirectory:true)
        try FileManager.default.createDirectory(at:compiled,withIntermediateDirectories:true)
        try Data([1]).write(to:compiled.appendingPathComponent("coremldata.bin"))
        if manifest{try JSONSerialization.data(withJSONObject:["output":["depth":"ImageType GRAYSCALE_FLOAT16 518x392"]]).write(to:root.appendingPathComponent("DepthAnythingV2SmallF16.manifest.json"))}
    }
    func testOnlyPresentValidatedModelsProduceCombinations()throws {
        try fixture{resources,models in
            try depthART(.depthartSmall,root:models);try depthART(.depthartLarge,root:models);try v2(root:resources)
            let report=ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:supported)
            XCTAssertEqual(report.combinations.count,5)
            XCTAssertFalse(report.combinations.contains{$0["model"]=="depthartBase"})
            XCTAssertTrue(report.combinations.contains(["pipeline":"coremlMetal","model":"daV2Small"]))
            XCTAssertEqual(report.resources["depthartBase"]?.code,"DEPTHART_MODEL_MISSING")
            XCTAssertEqual(report.dictionary["stage"] as? String,"native-prediction")
            XCTAssertEqual(report.dictionary["dynamicWebGPUPreflightRequired"] as? Bool,true)
        }
    }
    func testInteropAndHalfPredictionFilterOnlyAffectedPipelines()throws {
        try fixture{resources,models in
            try depthART(.depthartSmall,root:models);try v2(root:resources)
            var device=supported;device.sharedEvent=false
            let withoutFence=ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:device)
            XCTAssertEqual(withoutFence.combinations.count,2)
            XCTAssertTrue(withoutFence.combinations.contains(["pipeline":"typegpu","model":"depthartSmall"]))
            XCTAssertFalse(withoutFence.combinations.contains{$0["pipeline"]=="typegpuMetal"})
            device.halfCompilation=false
            let withoutHalf=ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:device)
            XCTAssertEqual(withoutHalf.combinations,[["pipeline":"coremlMetal","model":"daV2Small"]])
            device.halfImageBacking=false
            XCTAssertTrue(ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:device).combinations.isEmpty)
        }
    }
    func testInvalidModelOutputAndMissingV2ContractAreResourceFailures()throws {
        try fixture{resources,models in
            try depthART(.depthartSmall,root:models,layout:"nchw");try v2(root:resources,manifest:false)
            let report=ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:supported)
            XCTAssertTrue(report.combinations.isEmpty)
            XCTAssertEqual(report.resources["depthartSmall"]?.code,"DEPTHART_RESOURCE_INVALID")
            XCTAssertEqual(report.resources["daV2Small"]?.code,"V2_OUTPUT_BACKING_CONTRACT_MISSING")
            XCTAssertEqual(report.rejected.first{$0["model"]=="depthartSmall"}?["stage"],"resources")
        }
    }
    func testMissingAROrReconstructShaderLibraryCannotAdvertisePairs()throws {
        try fixture{resources,models in
            try depthART(.depthartSmall,root:models)
            XCTAssertTrue(ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:false,native:supported).combinations.isEmpty)
            var device=supported;device.reconstructShaders=false
            let report=ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:true,native:device)
            XCTAssertTrue(report.combinations.isEmpty)
            XCTAssertEqual(report.rejected.first{$0["model"]=="depthartSmall"}?["code"],"RECONSTRUCT_SHADERS_MISSING")
        }
    }
    func testProductPhotoAvailabilityDoesNotRequireAROrWebGPUInterop() throws {
        try fixture { resources, models in
            try v2(root:resources)
            var device = supported
            device.sharedEvent = false; device.r32IOSurface = false; device.halfCompilation = false
            XCTAssertTrue(ReconstructCapabilityProbe.inspect(resourceRoot:resources,modelRoot:models,arSupported:false,native:device).combinations.isEmpty)
            let product = ReconstructCapabilityProbe.inspectProduct(resourceRoot:resources,native:device)
            XCTAssertEqual(product.combinations,[["pipeline":"coremlMetal","model":"daV2Small"]])
            XCTAssertEqual(product.models,[.daV2Small])
            XCTAssertEqual(Set(product.resources.keys),["daV2Small"])
            XCTAssertEqual(ReconstructCapabilityProbe.productDictionary(product)["dynamicWebGPUPreflightRequired"] as? Bool,false)
        }
    }
    func testProductAvailabilityRequiresV2ResourcesAndNativeFloat16MetalPath() throws {
        try fixture { resources, _ in
            XCTAssertTrue(ReconstructCapabilityProbe.inspectProduct(resourceRoot:resources,native:supported).combinations.isEmpty)
            try v2(root:resources)
            for field in [\ReconstructCapabilityProbe.DeviceEvidence.metal,\.cameraIOSurface,\.surfaceStorage,\.halfImageBacking,\.reconstructShaders] {
                var device = supported; device[keyPath:field] = false
                XCTAssertTrue(ReconstructCapabilityProbe.inspectProduct(resourceRoot:resources,native:device).combinations.isEmpty)
            }
        }
    }
    func testTinyNativeProbeUsesRealGPUInteropWithoutLoadingAModel()throws {
        guard let device=MTLCreateSystemDefaultDevice()else{throw XCTSkip("Native GPU hidden by the test sandbox")}
        let report=ReconstructCapabilityProbe.inspect(resourceBundle:.main,arSupported:true,device:device)
        XCTAssertTrue(report.native.metal);XCTAssertTrue(report.native.cameraIOSurface)
        XCTAssertTrue(report.native.sharedEvent);XCTAssertTrue(report.native.r32IOSurface)
        XCTAssertTrue(report.native.halfImageBacking);XCTAssertTrue(report.native.halfCompilation);XCTAssertTrue(report.native.surfaceStorage)
    }
}
