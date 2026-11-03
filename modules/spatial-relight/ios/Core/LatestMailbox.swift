import Foundation

/// A bounded replacement slot: a producer never queues stale camera frames.
final class LatestMailbox<Element>: @unchecked Sendable {
    private let lock = NSLock()
    private var latest: Element?

    func replace(with value: Element) {
        lock.lock()
        latest = value
        lock.unlock()
    }

    func take() -> Element? {
        lock.lock()
        defer { lock.unlock() }
        let result = latest
        latest = nil
        return result
    }

    func clear() {
        lock.lock()
        latest = nil
        lock.unlock()
    }
}
