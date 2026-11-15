import Foundation

/// Invalidation is synchronous, even while Core ML or a Metal command cannot be cancelled.
/// A token describes the exact consumer and AR coordinate system that requested work.
final class DepthWorkGate: @unchecked Sendable {
    struct Token: Equatable, Sendable {
        let epoch: UInt64
        let revision: UInt64
        let generation: UInt64
    }
    private let lock = NSLock()
    private var epoch: UInt64 = 0
    private var revision: UInt64 = 0
    private var generation: UInt64 = 0
    private var suspended = true
    private var closed = false

    var isClosed: Bool { lock.lock(); defer { lock.unlock() }; return closed }
    var isActive: Bool { lock.lock(); defer { lock.unlock() }; return !closed && !suspended }

    func token(for epoch: UInt64) -> Token? {
        lock.lock(); defer { lock.unlock() }
        guard !closed, !suspended, epoch == self.epoch else { return nil }
        return Token(epoch: epoch, revision: revision, generation: generation)
    }

    func accepts(_ token: Token) -> Bool {
        lock.lock(); defer { lock.unlock() }
        return !closed && !suspended && token.epoch == epoch && token.revision == revision && token.generation == generation
    }

    func suspend(epoch: UInt64) { transition(epoch: epoch, suspended: true) }
    func resume(epoch: UInt64) { transition(epoch: epoch, suspended: false) }
    func reset(epoch: UInt64) { transition(epoch: epoch, suspended: nil) }

    private func transition(epoch: UInt64, suspended: Bool?) {
        lock.lock(); defer { lock.unlock() }
        guard !closed else { return }
        self.epoch = epoch
        if let suspended { self.suspended = suspended }
        generation &+= 1
    }

    func setRevision(_ revision: UInt64) {
        lock.lock(); defer { lock.unlock() }
        guard !closed else { return }
        self.revision = revision
        generation &+= 1
    }

    func close() {
        lock.lock(); defer { lock.unlock() }
        closed = true
        suspended = true
        generation &+= 1
    }
}

/// Model identity is independent of AR epochs and geometry revisions. Loading may
/// finish while suspended, but an obsolete load can never publish or be installed.
final class DepthModelSelection: @unchecked Sendable {
    struct Token: Equatable, Sendable {
        let model: DepthModelKind
        var sceneDepth = false
        let generation: UInt64
    }
    private let lock = NSLock()
    private var token: Token
    private var closed = false
    init(model: DepthModelKind, sceneDepth: Bool = false) { token = Token(model: model, sceneDepth: sceneDepth, generation: 0) }
    var current: Token { lock.lock(); defer { lock.unlock() }; return token }
    func select(_ model: DepthModelKind, generation: UInt64, sceneDepth: Bool = false) {
        lock.lock(); defer { lock.unlock() }
        guard !closed, generation > token.generation else { return }
        token = Token(model: model, sceneDepth: sceneDepth, generation: generation)
    }
    func accepts(_ candidate: Token) -> Bool {
        lock.lock(); defer { lock.unlock() }; return !closed && candidate == token
    }
    func close() { lock.lock(); defer { lock.unlock() }; closed = true }
}
