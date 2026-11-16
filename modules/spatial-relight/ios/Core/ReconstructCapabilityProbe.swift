import Foundation
import Metal
import CoreVideo
import IOSurface

/// Cheap native prediction plus bounded resource metadata inspection. It never
/// opens a Core ML model or maps/reads DepthART weight payloads. Dawn features,
/// imported textures and pipelines still require the selection-time JS preflight.
enum ReconstructCapabilityProbe {
    struct DeviceEvidence {
        var metal = false
        var cameraIOSurface = false
        var halfCompilation = false
        var surfaceStorage = false
        var r32IOSurface = false
        var sharedEvent = false
        var halfImageBacking = false
        var reconstructShaders = false
        var deviceName = "unavailable"
        var dictionary: [String: Any] {
            ["metal":metal,"cameraIOSurface":cameraIOSurface,"halfMetalCompilation":halfCompilation,
             "rgba16Storage":surfaceStorage,"r32IOSurface":r32IOSurface,"sharedEvent":sharedEvent,"halfImageBacking":halfImageBacking,
             "reconstructShaders":reconstructShaders,"deviceName":deviceName]
        }
    }
    struct ResourceEvidence {
        let available: Bool
        let code: String
        let message: String
        var dictionary: [String: Any] { ["available":available,"code":code,"message":message] }
    }
    struct Report {
        let combinations: [[String:String]]
        let models: [DepthModelKind]
        let resources: [String:ResourceEvidence]
        let native: DeviceEvidence
        let rejected: [[String:String]]
        var dictionary: [String:Any] {
            ["stage":"native-prediction","dynamicWebGPUPreflightRequired":true,
             "validation":"Bounded model metadata and small native GPU resources; no model loaded, no payload hash or inference run",
             "native":native.dictionary,"resources":resources.mapValues(\.dictionary),"rejected":rejected,
             "dynamicChecks":["shader-f16","shared-texture-memory-iosurface","shared-fence-mtl-shared-event",
                              "R32 imported render attachment","native-window presenter and ownership handshake"]]
        }
    }

    static func productDictionary(_ report: Report) -> [String:Any] {
        ["stage":"native-prediction","dynamicWebGPUPreflightRequired":false,
         "validation":"V2 resource metadata and native Metal/Float16 output backing; Core ML load/compile is checked on scene start",
         "native":report.native.dictionary,"resources":report.resources.mapValues(\.dictionary),"rejected":report.rejected,
         "dynamicChecks":["Core ML model load/compile","Float16 output backing","Metal reconstruction pipelines"]]
    }

    static func inspect(resourceBundle:Bundle, modelBundle:Bundle = .main, arSupported:Bool,
                        device:MTLDevice? = MTLCreateSystemDefaultDevice()) -> Report {
        let native = inspectDevice(device, resourceBundle:resourceBundle)
        return inspect(resourceRoot:resourceBundle.resourceURL, modelRoot:modelBundle.resourceURL?.appendingPathComponent("DepthART",isDirectory:true),
                       arSupported:arSupported,native:native)
    }

    /// Evidence injection keeps resource/combination tests independent of a GPU.
    static func inspect(resourceRoot:URL?, modelRoot:URL?, arSupported:Bool, native:DeviceEvidence) -> Report {
        var resources:[String:ResourceEvidence]=[:]
        for model in DepthModelKind.allCases {
            resources[model.rawValue] = model.isDepthART ? depthARTResource(model,root:modelRoot) : coreMLResource(model,root:resourceRoot)
        }
        var combinations:[[String:String]]=[];var rejected:[[String:String]]=[]
        for (pipeline,model) in ["typegpu","typegpuMetal"].flatMap({ pipeline in
            [DepthModelKind.depthartSmall,.depthartBase,.depthartLarge].map { (pipeline,$0) }
        }) + [("coremlMetal",DepthModelKind.daV2Small)] {
            let failure:(String,String,String)?
            if !arSupported { failure=("device-prediction","AR_UNAVAILABLE","AR camera reconstruction is unavailable.") }
            else if resources[model.rawValue]?.available != true {
                let resource=resources[model.rawValue]!
                failure=("resources",resource.code,resource.message)
            } else if !native.metal || !native.cameraIOSurface || !native.surfaceStorage {
                failure=("device-prediction","NATIVE_GPU_UNAVAILABLE","Metal camera IOSurface or RGBA16 GPU storage is unavailable.")
            } else if !native.reconstructShaders {
                failure=("resources","RECONSTRUCT_SHADERS_MISSING","The bundled Metal library lacks the reconstruction/preroll shaders.")
            } else if model.isDepthART && !native.halfCompilation {
                failure=("device-prediction","NATIVE_HALF_UNAVAILABLE","The native device cannot compile half arithmetic; Dawn shader-f16 still requires runtime preflight.")
            } else if pipeline == "typegpuMetal" && (!native.r32IOSurface || !native.sharedEvent) {
                failure=("device-prediction","NATIVE_INTEROP_UNAVAILABLE","R32Float IOSurface or MTLSharedEvent is unavailable.")
            } else if pipeline == "coremlMetal" && !native.halfImageBacking {
                failure=("device-prediction","COREML_OUTPUT_INTEROP_UNAVAILABLE","Float16 CVPixelBuffer cannot be mapped as an R16Float Metal texture.")
            } else { failure=nil }
            if let failure { rejected.append(["pipeline":pipeline,"model":model.rawValue,"stage":failure.0,"code":failure.1,"message":failure.2]) }
            else { combinations.append(["pipeline":pipeline,"model":model.rawValue]) }
        }
        return Report(combinations:combinations,models:DepthModelKind.allCases.filter { resources[$0.rawValue]?.available == true },
                      resources:resources,native:native,rejected:rejected)
    }

    /// Photo reconstruction needs native V2 resources and Metal, independently
    /// of ARKit support and every Dawn/WebGPU interop requirement.
    static func inspectProduct(resourceRoot: URL?, native: DeviceEvidence) -> Report {
        let full = inspect(resourceRoot:resourceRoot,modelRoot:nil,arSupported:true,native:native)
        return Report(combinations:full.combinations.filter { $0["pipeline"] == "coremlMetal" },
            models:full.models.filter { $0 == .daV2Small },
            resources:full.resources.filter { $0.key == "daV2Small" },native:native,
            rejected:full.rejected.filter { $0["pipeline"] == "coremlMetal" })
    }

    private static func depthARTResource(_ model:DepthModelKind,root:URL?) -> ResourceEvidence {
        guard let file=root?.appendingPathComponent(model.resourceName).appendingPathExtension("depthart"),
              let fileSize=(try? file.resourceValues(forKeys:[.fileSizeKey]))?.fileSize, fileSize>=48,
              let handle=try? FileHandle(forReadingFrom:file) else {
            return ResourceEvidence(available:false,code:"DEPTHART_MODEL_MISSING",message:"Bundled \(model.resourceName).depthart is missing or truncated.")
        }
        defer { try? handle.close() }
        do {
            let header=try handle.read(upToCount:48) ?? Data()
            guard header.count==48,Array(header.prefix(8))==Array("DARTBND\0".utf8),u32(header,8)==1 else { throw GeometryError.invalidInput }
            let count=Int(u32(header,24))
            guard count>0,count<=2_097_152,48+count<=fileSize else { throw GeometryError.invalidInput }
            let json=try handle.read(upToCount:count) ?? Data()
            guard json.count==count,let manifest=try JSONSerialization.jsonObject(with:json) as? [String:Any],
                  manifest["schema"] as? String == "depthart.bundle.v1",
                  manifest["model"] as? String == model.resourceName.replacingOccurrences(of:"-balanced",with:""),
                  let output=manifest["output"] as? [String:Any],let tensorID=output["tensorId"] as? String,
                  let tensors=manifest["tensors"] as? [[String:Any]],
                  let tensor=tensors.first(where:{$0["id"] as? String==tensorID}),tensor["dtype"] as? String=="f32",
                  tensor["layout"] as? String=="hwc4",tensor["shape"] as? [Int]==[1,1,448,448],
                  let sections=manifest["weightSections"] as? [[String:Any]],!sections.isEmpty else { throw GeometryError.invalidInput }
            let payload=((48+count+255)/256)*256
            for section in sections {
                guard let offset=section["byteOffset"] as? Int,let length=section["byteLength"] as? Int,
                      offset>=0,length>0,offset<=fileSize-payload,length<=fileSize-payload-offset else { throw GeometryError.invalidInput }
            }
            return ResourceEvidence(available:true,code:"RESOURCE_METADATA_VALID",message:"DepthART v1 header, model/output metadata and payload bounds validated; payload not loaded or hashed.")
        } catch { return ResourceEvidence(available:false,code:"DEPTHART_RESOURCE_INVALID",message:"\(model.resourceName) has an invalid/truncated header, metadata, output contract or weight bounds.") }
    }
    private static func u32(_ bytes:Data,_ offset:Int)->UInt32 { bytes.withUnsafeBytes { UInt32(littleEndian:$0.loadUnaligned(fromByteOffset:offset,as:UInt32.self)) } }

    private static func coreMLResource(_ model:DepthModelKind,root:URL?) -> ResourceEvidence {
        guard let root else { return ResourceEvidence(available:false,code:"MODEL_RESOURCE_MISSING",message:"The native resource bundle is unavailable.") }
        let directories=[root,root.appendingPathComponent("Models",isDirectory:true)]
        let fm=FileManager.default
        for ext in ["mlmodelc","mlpackage"] {
            for directory in directories {
                let candidate=directory.appendingPathComponent(model.resourceName).appendingPathExtension(ext)
                guard let contents=try? fm.contentsOfDirectory(at:candidate,includingPropertiesForKeys:nil),!contents.isEmpty else { continue }
                if ext=="mlpackage" {
                    let data=candidate.appendingPathComponent("Data/com.apple.CoreML")
                    guard fm.fileExists(atPath:candidate.appendingPathComponent("Manifest.json").path),
                          fm.fileExists(atPath:data.appendingPathComponent("model.mlmodel").path),
                          let size=(try? data.appendingPathComponent("weights/weight.bin").resourceValues(forKeys:[.fileSizeKey]))?.fileSize,size>0 else { continue }
                }
                if model == .daV2Small {
                    let manifests=directories.map{$0.appendingPathComponent(model.resourceName+".manifest.json")}
                    guard manifests.contains(where:{ url in
                        guard let bytes=try? Data(contentsOf:url),let value=try? JSONSerialization.jsonObject(with:bytes) as? [String:Any],
                              let output=value["output"] as? [String:Any],let depth=output["depth"] as? String else{return false}
                        return depth.contains("GRAYSCALE_FLOAT16") && depth.contains("518") && depth.contains("392")
                    }) else { return ResourceEvidence(available:false,code:"V2_OUTPUT_BACKING_CONTRACT_MISSING",message:"Apple V2 ImageType Float16 output metadata is missing or incompatible.") }
                }
                return ResourceEvidence(available:true,code:"RESOURCE_PRESENT",message:"\(ext) resource metadata is present; Core ML load/compile and output backing are validated when selected.")
            }
        }
        return ResourceEvidence(available:false,code:"MODEL_RESOURCE_MISSING",message:"A nonempty \(model.resourceName).mlmodelc/mlpackage resource is missing.")
    }

    private static func inspectDevice(_ device:MTLDevice?,resourceBundle:Bundle)->DeviceEvidence {
        guard let device else { return DeviceEvidence() }
        var evidence=DeviceEvidence();evidence.metal=true;evidence.deviceName=device.name
        evidence.sharedEvent=device.makeSharedEvent() != nil
        let surface=MTLTextureDescriptor.texture2DDescriptor(pixelFormat:.rgba16Float,width:4,height:4,mipmapped:false)
        surface.usage=[.shaderRead,.shaderWrite];surface.storageMode = .private
        evidence.surfaceStorage=device.makeTexture(descriptor:surface) != nil
        let bytesPerRow=IOSurfaceAlignProperty(kIOSurfaceBytesPerRow,16)
        if let shared=IOSurfaceCreate([kIOSurfaceWidth:4,kIOSurfaceHeight:4,kIOSurfaceBytesPerElement:4,
            kIOSurfaceBytesPerRow:bytesPerRow,kIOSurfaceAllocSize:bytesPerRow*4,kIOSurfacePixelFormat:kCVPixelFormatType_DisparityFloat32] as CFDictionary) {
            let texture=MTLTextureDescriptor.texture2DDescriptor(pixelFormat:.r32Float,width:4,height:4,mipmapped:false)
            texture.usage=[.shaderRead,.renderTarget];texture.storageMode = .shared
            evidence.r32IOSurface=device.makeTexture(descriptor:texture,iosurface:shared,plane:0) != nil
        }
        var camera:CVPixelBuffer?;var cache:CVMetalTextureCache?
        if CVPixelBufferCreate(kCFAllocatorDefault,4,4,kCVPixelFormatType_420YpCbCr8BiPlanarFullRange,
            [kCVPixelBufferMetalCompatibilityKey:true,kCVPixelBufferIOSurfacePropertiesKey:[:]] as CFDictionary,&camera)==kCVReturnSuccess,
           let camera,CVMetalTextureCacheCreate(kCFAllocatorDefault,nil,device,nil,&cache)==kCVReturnSuccess,let cache {
            var y:CVMetalTexture?,uv:CVMetalTexture?
            let luma=CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault,cache,camera,nil,.r8Unorm,4,4,0,&y)
            let chroma=CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault,cache,camera,nil,.rg8Unorm,2,2,1,&uv)
            evidence.cameraIOSurface=luma==kCVReturnSuccess && chroma==kCVReturnSuccess && y != nil && uv != nil
        }
        var backing:CVPixelBuffer?
        if CVPixelBufferCreate(kCFAllocatorDefault,4,4,kCVPixelFormatType_OneComponent16Half,
            [kCVPixelBufferMetalCompatibilityKey:true,kCVPixelBufferIOSurfacePropertiesKey:[:]] as CFDictionary,&backing)==kCVReturnSuccess,
           let backing,let cache {
            var texture:CVMetalTexture?
            evidence.halfImageBacking=CVMetalTextureCacheCreateTextureFromImage(kCFAllocatorDefault,cache,backing,nil,.r16Float,4,4,0,&texture)==kCVReturnSuccess && texture != nil
        }
        let source="#include <metal_stdlib>\nusing namespace metal; kernel void probeHalf(device half *output [[buffer(0)]]) { output[0] = half(0.25) * half(0.5); }"
        evidence.halfCompilation=(try? device.makeLibrary(source:source,options:nil))?.makeFunction(name:"probeHalf") != nil
        if let url=try? RelightResources.shaderLibraryURL(in:resourceBundle),let library=try? device.makeLibrary(URL:url) {
            let required=["relightFullscreenVertex","reconstructFragment","reconstructRangeReset","reconstructRangeReduce", "reconstructHistogram","reconstructRangeFinalize","reconstructNormalize","reconstructSurface"]
            evidence.reconstructShaders=Set(required).isSubset(of:Set(library.functionNames))
        }
        return evidence
    }
}
