import CoreGraphics
import simd
import XCTest
@testable import RelightCore

final class PhotoMarkerTests: XCTestCase {
    func testPortraitAndLandscapeMarkersShareAspectFitAndRotatedAreaHitShape() {
        for image in [CGSize(width:1200,height:600),CGSize(width:600,height:1200)] {
            for viewport in [CGSize(width:300,height:700),CGSize(width:900,height:300)] {
                var light=LightState(basePosition:.zero); light.kind="area"; light.u=0.25; light.v=0.75
                light.areaWidth=0.6; light.areaHeight=0.2
                let transform=ImageGeometry.displayTransform(imageSize:image,viewport:viewport)
                let flat=ImageGeometry.marker(light,imageSize:image,viewport:viewport,imageToDisplay:transform)
                let displayed=CGPoint(x:0.25,y:0.75).applying(transform)
                XCTAssertEqual(flat.center.x,displayed.x*viewport.width,accuracy:1e-5)
                XCTAssertEqual(flat.center.y,displayed.y*viewport.height,accuracy:1e-5)
                XCTAssertGreaterThan(flat.path.boundingBox.width,flat.path.boundingBox.height)
                let q=simd_quatf(angle:.pi/2,axis:SIMD3(0,0,1)).vector
                light.orientationQuat=[q.x,q.y,q.z,q.w]
                let rotated=ImageGeometry.marker(light,imageSize:image,viewport:viewport,imageToDisplay:transform)
                XCTAssertEqual(rotated.path.boundingBox.width,flat.path.boundingBox.height,accuracy:1e-3)
                XCTAssertEqual(rotated.path.boundingBox.height,flat.path.boundingBox.width,accuracy:1e-3)
                XCTAssertTrue(rotated.contains(rotated.center))
                XCTAssertFalse(rotated.contains(CGPoint(x:-100,y:-100)))
                light.zPreview=2
                XCTAssertEqual(ImageGeometry.marker(light,imageSize:image,viewport:viewport,imageToDisplay:transform).center,rotated.center)
            }
        }
    }
    func testSpotDirectionRotatesInImageCoordinates() {
        var light=LightState(basePosition:.zero); light.kind="spot"
        let image=CGSize(width:800,height:400), viewport=CGSize(width:300,height:600)
        let transform=ImageGeometry.displayTransform(imageSize:image,viewport:viewport)
        let q=simd_quatf(angle:-.pi/2,axis:SIMD3(0,1,0)).vector
        light.orientationQuat=[q.x,q.y,q.z,q.w]
        let marker=ImageGeometry.marker(light,imageSize:image,viewport:viewport,imageToDisplay:transform)
        XCTAssertGreaterThan(marker.path.boundingBox.maxX,marker.center.x+20)
        XCTAssertLessThan(marker.path.boundingBox.minX,marker.center.x)
        XCTAssertTrue(marker.contains(CGPoint(x:marker.center.x+20,y:marker.center.y)))
    }
}
