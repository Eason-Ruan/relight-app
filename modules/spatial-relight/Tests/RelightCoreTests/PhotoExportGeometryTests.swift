import XCTest
@testable import RelightCore

final class PhotoExportGeometryTests: XCTestCase {
    func testOriginalSizeAndSmallMaximumNeverUpscale() {
        XCTAssertEqual(PhotoExportGeometry.outputSize(width: 8064, height: 6048, small: false), SIMD2(8064,6048))
        XCTAssertEqual(PhotoExportGeometry.outputSize(width: 8064, height: 6048, small: true), SIMD2(2048,1536))
        XCTAssertEqual(PhotoExportGeometry.outputSize(width: 1013, height: 2051, small: true), SIMD2(1012,2048))
        XCTAssertEqual(PhotoExportGeometry.outputSize(width: 200, height: 400, small: true), SIMD2(200,400))
    }
    func testTilesCoverEveryPixelExactlyOnceWithBoundedColorGutters() {
        let size = SIMD2(2051,1013), tiles = PhotoExportGeometry.tiles(size:size)
        var coverage = [UInt8](repeating:0,count:size.x*size.y)
        XCTAssertEqual(tiles.count,3)
        for tile in tiles {
            XCTAssertLessThanOrEqual(tile.width,1024); XCTAssertLessThanOrEqual(tile.height,1024)
            let color = PhotoExportGeometry.colorRect(tile:tile,size:size)
            XCTAssertTrue(color.contains(tile)); XCTAssertLessThanOrEqual(color.width,1026)
            for y in Int(tile.minY)..<Int(tile.maxY) { for x in Int(tile.minX)..<Int(tile.maxX) { coverage[y*size.x+x] += 1 } }
        }
        XCTAssertTrue(coverage.allSatisfy{$0==1})
        XCTAssertEqual(tiles.last,CGRect(x:2048,y:0,width:3,height:1013))
    }
}
