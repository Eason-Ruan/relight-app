import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturedSnapshot, Capabilities, LightDraft, NativeError, SceneContext, SessionState, SpatialRelightAdapter } from '../../../modules/spatial-relight/src/types';
import { EditorViewModel } from './EditorViewModel';

const capabilities: Capabilities = { arSupported: true, imageSupported: false, maxLights: 1, supportedSpaces: ['arWorld'], supportedColorModes: ['rgb'], orientationSupported: false, models: ['da3'], renderModes: ['camera', 'relight', 'depth', 'normals'], computePolicy: 'cpuAndNeuralEngine' };
function state(overrides: Partial<SessionState> = {}): SessionState {
  return { sessionId: 'session-1', sceneEpoch: 1, eventSeq: 1, stateRevision: 1, appliedDraftSeq: 0, lifecycle: 'running', previewReady: true, viewportRevision: 1, modelState: 'ready', tracking: 'normal', mapping: 'mapped', calibrationSelected: true, geometryStatus: 'valid', canSave: true,
    lights: [{ lightId: 'lamp', space: 'arWorld', pose: { positionM: { x: 2, y: 1.6, z: -3 }, orientationQuat: [0, 0, 0, 1] }, colorMode: 'rgb', colorInputRGB: [1, 1, 1], colorLinearRGB: [1, 1, 1], colorTransformVersion: 'linear-srgb-v1', basePositionM: { x: 2, y: 1, z: -3 }, heightM: 0.6, intensityScale: 1 }], ...overrides };
}
const archived: CapturedSnapshot = { schemaVersion: 1, mapId: 'map-1', lights: state().lights, appliedDraftSeq: 0, stateRevision: 1, createdAt: '2026-11-03T10:00:00Z', referenceImageUri: 'file:///map.jpg', mapAssetRefs: { worldMapAssetId: 'world-map' } };
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolve_, reject_) => { resolve = resolve_; reject = reject_; });
  return { promise, resolve, reject };
}
async function settle() { for (let index = 0; index < 20; index++) await Promise.resolve(); }

function harness() {
  let current = state({ lifecycle: 'created', previewReady: false });
  const stateListeners = new Set<(value: SessionState) => void>();
  const errorListeners = new Set<(value: NativeError) => void>();
  const engine: SpatialRelightAdapter = {
    getCapabilities: vi.fn(async () => capabilities),
    openScene: vi.fn(async () => current),
    startScene: vi.fn(async () => { current = state({ ...current, lifecycle: 'running', previewReady: true }); return current; }),
    getState: vi.fn(async () => current),
    applyDraft: vi.fn(async (_context: SceneContext, seq: number, lights: LightDraft[]) => {
      current = state({ ...current, eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1, appliedDraftSeq: seq, lights: lights.map((light) => ({ ...light, colorLinearRGB: light.colorInputRGB!, colorTransformVersion: 'linear-srgb-v1', basePositionM: current.lights[0].basePositionM, heightM: light.pose.positionM.y - current.lights[0].basePositionM.y })) });
      return { status: 'applied' as const, state: current };
    }),
    selectCalibration: vi.fn(async () => current),
    placeOrMoveLight: vi.fn(async () => current),
    captureSnapshot: vi.fn(async (_context, seq, revision) => ({ ...archived, appliedDraftSeq: seq, stateRevision: revision })),
    suspendScene: vi.fn(async () => { current = state({ ...current, lifecycle: 'suspended', eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1 }); return current; }),
    resumeScene: vi.fn(async () => { current = state({ ...current, lifecycle: 'running', sceneEpoch: current.sceneEpoch + 1, eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1 }); return current; }),
    closeScene: vi.fn(async () => undefined),
    getLastDemoSnapshot: vi.fn(async () => null),
    subscribeState: (listener) => { stateListeners.add(listener); return () => { stateListeners.delete(listener); }; },
    subscribeError: (listener) => { errorListeners.add(listener); return () => { errorListeners.delete(listener); }; },
  };
  const vm = new EditorViewModel(engine);
  return { engine, vm, ready: () => { current = state({ ...current, previewReady: true }); vm.previewReady(current.sessionId, current.viewportRevision); }, emit: (value: SessionState) => { current = value; stateListeners.forEach((listener) => listener(value)); }, emitError: (value: NativeError) => errorListeners.forEach((listener) => listener(value)), listeners: stateListeners };
}
const cleanups: (() => void)[] = [];
afterEach(() => { cleanups.splice(0).forEach((cleanup) => cleanup()); vi.useRealTimers(); });
async function connected() { const h = harness(); cleanups.push(h.vm.connect()); await settle(); h.ready(); await settle(); return h; }

describe('EditorViewModel native lifecycle', () => {
  it('binds a real native preview but never starts an AR session on unsupported devices', async () => {
    const h = harness();
    vi.mocked(h.engine.getCapabilities).mockResolvedValue({ ...capabilities, arSupported: false });
    cleanups.push(h.vm.connect()); await settle();
    expect(h.vm.getSnapshot().phase).toBe('unsupported');
    expect(h.engine.openScene).toHaveBeenCalledWith({ projectId: 'demo', mode: 'ar' });
    expect(h.vm.getSnapshot().session?.lifecycle).toBe('created');
    h.ready(); await settle();
    expect(h.engine.getState).toHaveBeenCalled();
    expect(h.engine.startScene).not.toHaveBeenCalled();
    expect(h.vm.getSnapshot().session?.previewReady).toBe(true);
    expect(h.vm.getSnapshot().phase).toBe('unsupported');
    await h.vm.newScene(); await h.vm.restoreLatest();
    expect(h.engine.openScene).toHaveBeenCalledTimes(1);
  });
  it('starts a supported scene only after preview binding and only once across repeated layout events', async () => {
    const h = harness(); const start = deferred<SessionState>();
    vi.mocked(h.engine.startScene).mockReturnValue(start.promise);
    cleanups.push(h.vm.connect()); await settle();
    expect(h.engine.startScene).not.toHaveBeenCalled();
    h.ready(); h.ready(); await settle();
    expect(h.engine.startScene).toHaveBeenCalledOnce();
    start.resolve(state()); await settle();
    expect(h.vm.getSnapshot().phase).toBe('ready');
  });
  it('waits for foreground before starting a newly bound preview', async () => {
    const h = harness(); h.vm.setAppActive(false);
    cleanups.push(h.vm.connect()); await settle(); h.ready(); await settle();
    expect(h.engine.startScene).not.toHaveBeenCalled();
    h.vm.setAppActive(true); await settle();
    expect(h.engine.startScene).toHaveBeenCalledOnce();
    expect(h.vm.getSnapshot().phase).toBe('ready');
  });
  it('allows a new-scene retry after a preview binding error', async () => {
    const h = harness(); cleanups.push(h.vm.connect()); await settle();
    h.vm.viewError({ code: 'VIEW_FAILED', message: '原生预览绑定失败', recoverable: true, sessionId: 'session-1' });
    expect(h.vm.getSnapshot().busy).toBe(false);
    expect(h.vm.getSnapshot().phase).toBe('error');
    await h.vm.newScene();
    expect(h.engine.openScene).toHaveBeenCalledTimes(2);
  });
  it('closes a late openScene from a StrictMode cleanup and keeps the remount', async () => {
    const h = harness(); const opening = deferred<SessionState>();
    vi.mocked(h.engine.openScene).mockReturnValueOnce(opening.promise).mockResolvedValueOnce(state({ sessionId: 'session-2' }));
    vi.mocked(h.engine.startScene).mockResolvedValue(state({ sessionId: 'session-2' }));
    const disconnect = h.vm.connect(); await settle(); disconnect();
    cleanups.push(h.vm.connect()); await settle();
    expect(h.engine.openScene).toHaveBeenCalledTimes(1);
    opening.resolve(state({ sessionId: 'orphan' })); await settle();
    expect(h.engine.closeScene).toHaveBeenCalledWith('orphan');
    expect(h.vm.getSnapshot().session?.sessionId).toBe('session-2');
    expect(h.listeners.size).toBe(1);
  });
  it('unsubscribes, closes and ignores late state after disconnect', async () => {
    const h = await connected(); cleanups.pop()!();
    h.emit(state({ stateRevision: 999, eventSeq: 999 }));
    expect(h.listeners.size).toBe(0);
    expect(h.vm.getSnapshot().session).toBeNull();
    expect(h.engine.closeScene).toHaveBeenCalledWith('session-1');
  });
  it('orders native full state by session, epoch, revision and event sequence', async () => {
    const h = await connected();
    h.emit(state({ eventSeq: 4, stateRevision: 5 }));
    h.emit(state({ eventSeq: 3, stateRevision: 4, tracking: 'limited' }));
    h.emit(state({ sessionId: 'wrong', eventSeq: 20, stateRevision: 20 }));
    expect(h.vm.getSnapshot().session?.tracking).toBe('normal');
    h.emit(state({ sceneEpoch: 2, eventSeq: 1, stateRevision: 1, tracking: 'relocalizing' }));
    h.emit(state({ sceneEpoch: 1, eventSeq: 99, stateRevision: 99 }));
    expect(h.vm.getSnapshot().session?.tracking).toBe('relocalizing');
  });
  it('surfaces actual native failure and ignores errors from old sessions', async () => {
    const h = await connected();
    h.emitError({ code: 'OLD', message: 'old error', recoverable: false, sessionId: 'other' });
    expect(h.vm.getSnapshot().error).toBeNull();
    h.emitError({ code: 'MODEL_FAILED', message: '模型加载失败', recoverable: false, sessionId: 'session-1', sceneEpoch: 1 });
    expect(h.vm.getSnapshot().error).toBe('模型加载失败');
  });
  it('serializes suspend/resume and accepts the resumed epoch', async () => {
    const h = await connected(); const pause = deferred<SessionState>();
    vi.mocked(h.engine.suspendScene).mockReturnValueOnce(pause.promise);
    h.vm.setAppActive(false); await settle(); h.vm.setAppActive(true); await settle();
    expect(h.engine.resumeScene).not.toHaveBeenCalled();
    pause.resolve(state({ lifecycle: 'suspended', eventSeq: 2, stateRevision: 2 })); await settle();
    expect(h.engine.resumeScene).toHaveBeenCalledOnce();
    expect(h.vm.getSnapshot().session?.sceneEpoch).toBe(2);
  });
});

describe('EditorViewModel light draft and archives', () => {
  it('uses base plane height and flushes final slider values before capture', async () => {
    const h = await connected(); vi.useFakeTimers();
    h.vm.setHeight(1.2); h.vm.completeHeight(2.3); h.vm.completeIntensity(3.8);
    await h.vm.save();
    const lastDraft = vi.mocked(h.engine.applyDraft).mock.calls.at(-1)!;
    expect(lastDraft[2][0].pose.positionM).toEqual({ x: 2, y: 3.3, z: -3 });
    expect(lastDraft[2][0].intensityScale).toBe(3.8);
    expect(h.engine.captureSnapshot).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', sceneEpoch: 1 }), lastDraft[1], h.vm.getSnapshot().session!.stateRevision);
    expect(h.vm.getSnapshot().lastSnapshot?.mapId).toBe('map-1');
  });
  it('preserves a newer local draft when an earlier in-flight draft completes', async () => {
    const h = await connected(); const first = deferred<{ status: 'applied'; state: SessionState }>();
    vi.mocked(h.engine.applyDraft).mockReturnValueOnce(first.promise);
    h.vm.completeIntensity(2); h.vm.setIntensity(4);
    first.resolve({ status: 'applied', state: state({ appliedDraftSeq: 1, eventSeq: 2, stateRevision: 2, lights: state().lights.map((light) => ({ ...light, intensityScale: 2 })) }) });
    await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().drafts[0].intensityScale).toBe(4);
    expect(h.engine.applyDraft).toHaveBeenCalledTimes(2);
  });
  it('invalidates queued drafts when native advances the scene epoch', async () => {
    const h = await connected(); vi.useFakeTimers();
    h.vm.setIntensity(4); h.emit(state({ sceneEpoch: 2, eventSeq: 2, stateRevision: 2, appliedDraftSeq: 0 }));
    await vi.runAllTimersAsync();
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
    expect(h.vm.getSnapshot().draftSeq).toBe(0);
    expect(h.vm.getSnapshot().drafts[0].intensityScale).toBe(1);
  });
  it('does not capture after a rejected draft and exposes the error', async () => {
    const h = await connected(); vi.mocked(h.engine.applyDraft).mockRejectedValue(new Error('原生参数拒绝'));
    h.vm.setIntensity(2); await h.vm.save();
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
    expect(h.vm.getSnapshot().error).toBe('原生参数拒绝');
  });
  it('decodes arbitrary UI color to linear RGB', async () => {
    const h = await connected(); h.vm.applyColor('#808040'); await h.vm.flushDrafts();
    const color = vi.mocked(h.engine.applyDraft).mock.calls.at(-1)![2][0].colorInputRGB!;
    expect(color[0]).toBeCloseTo(0.2158605, 6);
    expect(color[2]).toBeCloseTo(0.05126946, 6);
  });
  it('does not overwrite a partially typed color when geometry events arrive', async () => {
    const h = await connected(); h.vm.setColorInput('#12');
    h.emit(state({ eventSeq: 2, stateRevision: 2 }));
    expect(h.vm.getSnapshot().colorHex).toBe('#12');
    h.vm.applyColor();
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
    expect(h.vm.getSnapshot().error).toContain('六位');
  });
  it('rebases queued height and color edits when a native gesture moves the base', async () => {
    const h = await connected(); vi.useFakeTimers(); h.vm.setHeight(2);
    const moved = state({ eventSeq: 2, stateRevision: 2, source: 'gesture', lights: state().lights.map((light) => ({ ...light, basePositionM: { x: 5, y: 2, z: -8 }, pose: { ...light.pose, positionM: { x: 5, y: 2.6, z: -8 } } })) });
    h.emit(moved); await h.vm.flushDrafts();
    const draft = vi.mocked(h.engine.applyDraft).mock.calls.at(-1)!;
    expect(draft[2][0].pose.positionM).toEqual({ x: 5, y: 4, z: -8 });
    expect(draft[1]).toBe(2);
  });
  it('surfaces archive read errors without preventing real AR startup', async () => {
    const h = harness(); vi.mocked(h.engine.getLastDemoSnapshot).mockRejectedValue(new Error('损坏的存档'));
    cleanups.push(h.vm.connect()); await settle(); h.ready(); await settle();
    expect(h.vm.getSnapshot().phase).toBe('ready');
    expect(h.vm.getSnapshot().error).toContain('损坏的存档');
  });
  it('retains ownership of the old scene when native close fails', async () => {
    const h = await connected(); vi.mocked(h.engine.closeScene).mockRejectedValueOnce(new Error('关闭失败'));
    await h.vm.newScene();
    expect(h.vm.getSnapshot().session?.sessionId).toBe('session-1');
    expect(h.vm.getSnapshot().error).toBe('关闭失败');
    cleanups.pop()!(); await settle();
    expect(h.engine.closeScene).toHaveBeenCalledTimes(2);
  });
  it('restores by closing the old session and opening a fresh session with only mapId', async () => {
    const h = harness(); vi.mocked(h.engine.getLastDemoSnapshot).mockResolvedValue(archived);
    cleanups.push(h.vm.connect()); await settle(); h.ready(); await settle();
    const restored = state({ sessionId: 'restored', lifecycle: 'created', tracking: 'relocalizing', geometryStatus: 'waitingCalibration', calibrationSelected: false, canSave: false });
    vi.mocked(h.engine.openScene).mockResolvedValue(restored);
    vi.mocked(h.engine.getState).mockResolvedValue(restored);
    vi.mocked(h.engine.startScene).mockResolvedValue(state({ sessionId: 'restored', tracking: 'relocalizing', geometryStatus: 'waitingCalibration', calibrationSelected: false, canSave: false }));
    await h.vm.restoreLatest();
    h.vm.previewReady('restored', 1); await settle();
    expect(h.engine.closeScene).toHaveBeenCalledWith('session-1');
    expect(h.engine.openScene).toHaveBeenLastCalledWith({ projectId: 'demo', mode: 'ar', mapId: 'map-1' });
    expect(h.vm.getSnapshot().session?.sessionId).toBe('restored');
    expect(h.vm.getSnapshot().session?.canSave).toBe(false);
    expect(h.vm.getSnapshot().notice).toContain('重新选择校准面');
  });
});
