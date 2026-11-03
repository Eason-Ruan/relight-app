import XCTest
@testable import RelightCore

final class PipelineProfilerTests: XCTestCase {
    func testBoundedStageRingsPreserveLowFrequencyData() {
        let profiler = PipelineProfiler(capacity: 3)
        profiler.record(.inference, frame: 1, epoch: 7, start: 100, milliseconds: 10)
        for frame in 0..<20 {
            profiler.record(.renderGPU, frame: UInt64(frame), epoch: 7, start: 100, milliseconds: Double(frame))
        }
        let rows = profiler.snapshot()
        XCTAssertEqual(rows.count, 4)
        XCTAssertEqual(rows.filter { $0.stage == .renderGPU }.map(\.frame).sorted(), [17, 18, 19])
        XCTAssertEqual(rows.filter { $0.stage == .inference }.count, 1)
    }
    func testWindowUsesCompletionAndIncludesFailuresWithoutInventingZeroes() {
        let profiler = PipelineProfiler()
        for index in 1...20 {
            profiler.record(.inference, frame: UInt64(index), epoch: 1, start: 10,
                            milliseconds: Double(index), succeeded: index != 20)
        }
        profiler.record(.mesh, frame: 1, epoch: 1, start: 0, milliseconds: 20)
        profiler.record(.mesh, frame: 2, epoch: 1, start: 11, milliseconds: .nan)
        let rows = profiler.summary(now: 12, window: 5)
        XCTAssertEqual(rows.count, 1)
        XCTAssertEqual(rows[0].count, 20)
        XCTAssertEqual(rows[0].failures, 1)
        XCTAssertEqual(rows[0].median, 10)
        XCTAssertEqual(rows[0].p95, 19)
        XCTAssertEqual(rows[0].hz, 4)
        profiler.reset()
        XCTAssertTrue(profiler.summary(now: 12).isEmpty)
    }
    func testCSVRetainsCorrelationAndQuotesNotes() {
        let profiler = PipelineProfiler()
        profiler.record(.calibration, frame: 81, epoch: 9, start: 10, milliseconds: 2,
                        succeeded: false, note: "bad, \"plane\"")
        XCTAssertTrue(profiler.exportCSV().contains("calibration,81,9,10.0,2.0,0,\"bad, \"\"plane\"\"\""))
    }
}
