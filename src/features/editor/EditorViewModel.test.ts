import type {ProjectEditorPort} from './ProjectEditorPort';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturedSnapshot, Capabilities, LightDraft, NativeError, SceneContext, SessionState, SpatialRelightAdapter } from '../../../modules/spatial-relight/src/types';
import { EditorViewModel } from './EditorViewModel';

const capabilities: Capabilities = { arSupported: true, imageSupported: false, maxLights: 1, supportedSpaces: ['arWorld'], supportedColorModes: ['rgb'], orientationSupported: false, models: ['daV2Small', 'da3'], renderModes: ['camera', 'relight', 'depth', 'normals'], computePolicy: 'cpuAndNeuralEngine' };
function state(overrides: Partial<SessionState> = {}): SessionState {
  return { sessionId: 'session-1', sceneEpoch: 1, eventSeq: 1, stateRevision: 1, appliedDraftSeq: 0, lifecycle: 'running', previewReady: true, viewportRevision: 1, depthModel: 'daV2Small', modelState: 'ready', tracking: 'normal', mapping: 'mapped', calibrationSelected: true, geometryStatus: 'valid', canSave: true,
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
    setDepthModel: vi.fn(async (_context, depthModel) => {
      current = state({ ...current, depthModel, modelState: 'loading', modelMessage: undefined, geometryStatus: 'stale', eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1 });
      return current;
    }),
    setSceneAppearance: vi.fn(async (_context, appearance) => {current = state({...current, ...appearance, eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1}); return current;}),
    setReconstruction: vi.fn(async (_context, options) => {
      current=state({...current,pipeline:options.pipeline,depthModel:options.model,timing:options.timing,showBulbs:options.showBulbs,modelState:'loading',eventSeq:current.eventSeq+1});
      return current;
    }),
    applyDraft: vi.fn(async (_context: SceneContext, seq: number, lights: LightDraft[], ambientExposure?: number) => {
      current = state({ ...current, eventSeq: current.eventSeq + 1, stateRevision: current.stateRevision + 1, appliedDraftSeq: seq, ambientExposure, lights: lights.map((light) => ({ ...light, colorLinearRGB: light.colorInputRGB!, colorTransformVersion: 'linear-srgb-v1', basePositionM: current.lights[0]?.basePositionM, heightM: light.space === 'arWorld' ? light.pose.positionM.y - (current.lights[0]?.basePositionM?.y ?? 0) : 0 })) });
      return { status: 'applied' as const, state: current };
    }),
    useDeviceDepth: vi.fn(async () => { current = state({...current, depthSelection:'deviceDefault',depthSource:'sceneDepth',modelState:'ready',eventSeq:current.eventSeq+1}); return current; }),
    resumeAutomaticCalibration: vi.fn(async () => { current = state({...current,calibrationMode:'automatic',calibrationSelected:false,eventSeq:current.eventSeq+1}); return current; }),
    selectCalibration: vi.fn(async () => current),
    placeOrMoveLight: vi.fn(async () => current),
    captureSnapshot: vi.fn(async (_context, seq, revision) => ({ ...archived, ambientExposure: current.ambientExposure, appliedDraftSeq: seq, stateRevision: revision })),
    captureRelitPhoto: vi.fn(async () => ({uri:'file:///photo.jpg',effectApplied:true})),
    switchCamera: vi.fn(async (_context,front,seq) => {
      current=state({...current,cameraFacing:front?'front':'back',lights:[],appliedDraftSeq:seq,tracking:'initializing',eventSeq:current.eventSeq+1,stateRevision:current.stateRevision+1});
      return current;
    }),
    startRelitVideo: vi.fn(async () => ({recording:true})),
    stopRelitVideo: vi.fn(async () => ({uri:'file:///video.mp4'})),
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
  it('retains placement mode and the lamp while depth waits for another plane', async () => {
    const h = await connected();
    h.vm.setInteractionMode('light');
    h.emit(state({ calibrationSelected: false, geometryStatus: 'waitingCalibration', eventSeq: 10, stateRevision: 10 }));
    expect(h.vm.getSnapshot().interactionMode).toBe('light');
    expect(h.vm.getSnapshot().session?.lights).toEqual(state().lights);
  });
  it('binds a real native preview but never starts an AR session on unsupported devices', async () => {
    const h = harness();
    vi.mocked(h.engine.getCapabilities).mockResolvedValue({ ...capabilities, arSupported: false });
    cleanups.push(h.vm.connect()); await settle();
    expect(h.vm.getSnapshot().phase).toBe('unsupported');
    expect(h.engine.openScene).toHaveBeenCalledWith({ projectId: 'demo', mode: 'ar', depthProfile: 'productReconstruct' });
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
    h.emitError({ code: 'CAMERA_FAILED', message: '相机失败', recoverable: false, sessionId: 'session-1', sceneEpoch: 1 });
    expect(h.vm.getSnapshot().error).toBe('相机失败');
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
  it('clears lamps after switching camera and uses a fresh native draft sequence',async()=>{
    const h=await connected();
    h.vm.completeIntensity(2);
    await h.vm.switchCamera(true);
    expect(h.engine.switchCamera).toHaveBeenCalledWith(expect.objectContaining({sessionId:'session-1'}),true,expect.any(Number));
    expect(h.vm.getSnapshot()).toMatchObject({drafts:[],selectedLightId:undefined,session:{cameraFacing:'front',lights:[],tracking:'initializing'}});
    expect(h.vm.getSnapshot().draftSeq).toBe(h.vm.getSnapshot().session?.appliedDraftSeq);
  });
  it('applies pending light changes before taking a photo or starting video', async () => {
    const h=await connected();
    h.vm.completeIntensity(2.4);
    expect(await h.vm.captureRelitPhoto()).toEqual({uri:'file:///photo.jpg',effectApplied:true});
    expect(vi.mocked(h.engine.applyDraft).mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(h.engine.captureRelitPhoto!).mock.invocationCallOrder[0]);
    h.vm.completeIntensity(3.2);
    await h.vm.startRelitVideo();
    expect(vi.mocked(h.engine.applyDraft).mock.invocationCallOrder.at(-1)!).toBeLessThan(vi.mocked(h.engine.startRelitVideo!).mock.invocationCallOrder[0]);
    expect(await h.vm.stopRelitVideo()).toEqual({uri:'file:///video.mp4'});
  });
  it('edits only the selected light, then deletes it without a late observation resurrecting it', async () => {
    const h = await connected();
    const first = state().lights[0];
    if (first.kind && first.kind !== 'point') throw new Error('Expected legacy point fixture');
    const second = {...first, lightId: 'softbox', kind: 'area' as const, areaWidth: .6, areaHeight: .4, softness: .5};
    h.emit(state({lights: [first, second], eventSeq: 2, stateRevision: 2}));
    h.vm.selectLight('softbox');
    h.vm.setShapeValue('areaWidth', 1.4);
    h.vm.completeIntensity(3);
    await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().drafts.map(item => item.intensityScale)).toEqual([1,3]);
    expect(h.vm.getSnapshot().drafts[1].areaWidth).toBe(1.4);
    h.vm.deleteLight('softbox');
    await h.vm.flushDrafts();
    h.emit(state({lights: [first, second], stateRevision: 2, eventSeq: 200, tracking:'limited'}));
    expect(h.vm.getSnapshot().drafts.map(item => item.lightId)).toEqual(['lamp']);
    expect(h.vm.getSnapshot().selectedLightId).toBe('lamp');
    expect(h.vm.getSnapshot().session?.tracking).toBe('limited');
    h.vm.deleteLight('lamp');
    await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().drafts).toEqual([]);
  });
  it('uses base plane height and flushes final slider values before capture', async () => {
    const h = await connected(); vi.useFakeTimers();
    h.vm.setHeight(1.2); h.vm.completeHeight(2.3); h.vm.completeIntensity(3.8);
    await h.vm.save();
    const lastDraft = vi.mocked(h.engine.applyDraft).mock.calls.at(-1)!;
    expect(lastDraft[2][0].space === 'arWorld' && lastDraft[2][0].pose.positionM).toEqual({ x: 2, y: 3.3, z: -3 });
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
    const moved = state({ eventSeq: 2, stateRevision: 2, source: 'gesture', lights: state().lights.filter(light => light.space === 'arWorld').map((light) => ({ ...light, basePositionM: { x: 5, y: 2, z: -8 }, pose: { ...light.pose, positionM: { x: 5, y: 2.6, z: -8 } } })) });
    h.emit(moved); await h.vm.flushDrafts();
    const draft = vi.mocked(h.engine.applyDraft).mock.calls.at(-1)!;
    expect(draft[2][0].space === 'arWorld' && draft[2][0].pose.positionM).toEqual({ x: 5, y: 4, z: -8 });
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
    expect(h.engine.openScene).toHaveBeenLastCalledWith({ projectId: 'demo', mode: 'ar', mapId: 'map-1', depthProfile: 'productReconstruct' });
    expect(h.vm.getSnapshot().session?.sessionId).toBe('restored');
    expect(h.vm.getSnapshot().session?.canSave).toBe(false);
    expect(h.vm.getSnapshot().notice).toContain('重定位后即可放灯');
  });
});


describe('EditorViewModel business project handoff',()=>{
  async function projectHarness(opened: {projectId:string;revisionId?:string;mapId?:string;lights?:LightDraft[]}={projectId:'project-real'},waiting=false){
    const h=harness();
    if(waiting)vi.mocked(h.engine.startScene).mockImplementation(async()=>{
      const started=state({tracking:'relocalizing',calibrationSelected:false,canSave:false});
      h.emit(started);return started;
    });
    const port={open:vi.fn(async()=>opened),save:vi.fn(async()=> 'revision-new')};
    const vm=new EditorViewModel(h.engine,port);
    cleanups.push(vm.connect());await settle();
    h.emit(state({lifecycle:'created',previewReady:true}));
    vm.previewReady('session-1',1);await settle();
    return {h,port,vm};
  }
  it('uses a real project ID and waits for database success before showing saved',async()=>{
    const {h,port,vm}=await projectHarness();
    expect(h.engine.openScene).toHaveBeenCalledWith({projectId:'project-real',mode:'ar',depthProfile:'productReconstruct'});
    expect(h.engine.getLastDemoSnapshot).not.toHaveBeenCalled();
    const saved=deferred<string>();port.save.mockReturnValue(saved.promise);
    const pending=vm.save();await settle();
    expect(vm.getSnapshot().notice).not.toBe('项目已保存到本机。');
    saved.resolve('revision-saved');await pending;
    expect(port.save).toHaveBeenCalledWith(expect.objectContaining({mapId:'map-1'}),0,1,undefined,[]);
    expect(vm.getSnapshot().savedRevisionId).toBe('revision-saved');
    expect(vm.getSnapshot().notice).toBe('项目已保存到本机。');
  });
  it('saves an extending map before relighting is ready and can reuse that version after tracking drops', async () => {
    const {h, vm, port} = await projectHarness();
    h.emit(state({eventSeq:10, mapping:'limited', canSave:false}));
    expect(await vm.save()).toBeNull();
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
    expect(vm.getSnapshot().error).toContain('空间地图');

    h.emit(state({eventSeq:11, mapping:'extending', canSave:true, geometryStatus:'stale', depthStatus:'preparing', calibrationSelected:false}));
    expect(await vm.save()).toBe('revision-new');
    h.emit(state({eventSeq:12, mapping:'limited', canSave:false}));
    expect(await vm.save()).toBe('revision-new');
    expect(h.engine.captureSnapshot).toHaveBeenCalledTimes(1);
    expect(port.save).toHaveBeenCalledTimes(1);
  });
  it('preserves the applied draft and displays an error after database conflict',async()=>{
    const {port,vm}=await projectHarness();
    vm.setIntensity(2);await vm.flushDrafts();
    port.save.mockRejectedValue(new Error('HEAD_CONFLICT'));
    await vm.save();
    expect(vm.getSnapshot().error).toBe('HEAD_CONFLICT');
    expect(vm.getSnapshot().drafts[0].intensityScale).toBe(2);
    expect(vm.getSnapshot().savedRevisionId).toBeUndefined();
  });
  it('applies historical lights after relocalization without waiting for calibration',async()=>{
    const desired={...state().lights[0],intensityScale:0.25};
    const {h,vm}=await projectHarness({projectId:'project-history',revisionId:'old-version',mapId:'map-old',lights:[desired]});
    // Native state in the harness is already normal/calibrated after start; restoration is flushed.
    await vm.flushDrafts();await settle();
    expect(h.engine.applyDraft).toHaveBeenCalledWith(expect.anything(),expect.any(Number),[expect.objectContaining({intensityScale:0.25})],0.50);
    expect(vm.getSnapshot().restorationPending).toBe(false);
    expect(vm.getSnapshot().drafts[0].intensityScale).toBe(0.25);
  });
  it('keeps save disabled until native relocalization and historical draft acknowledgement',async()=>{
    const desired={...state().lights[0],intensityScale:0.4};
    const {h,vm}=await projectHarness({projectId:'project-waiting',revisionId:'old',mapId:'map-old',lights:[desired]},true);
    expect(vm.getSnapshot().restorationPending).toBe(true);
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
    await vm.save();expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
    h.emit(state({eventSeq:2,stateRevision:2,tracking:'normal',calibrationSelected:false,geometryStatus:'stale',canSave:true}));
    await settle();await vm.flushDrafts();
    expect(vm.getSnapshot().restorationPending).toBe(false);
    expect(vm.getSnapshot().drafts[0].intensityScale).toBe(0.4);
  });
  it('never starts a scene when project loading fails',async()=>{
    const h=harness(),port={open:vi.fn(async()=>{throw new Error('Project not found');}),save:vi.fn(async()=> 'unused')};
    const vm=new EditorViewModel(h.engine,port);cleanups.push(vm.connect());await settle();
    expect(vm.getSnapshot().phase).toBe('error');expect(h.engine.openScene).not.toHaveBeenCalled();
  });
});

describe('EditorViewModel personal template handoff (scripted owner port)',()=>{
  async function setup(){
    const h=harness();
    const port={
      open:vi.fn(async()=>({projectId:'project-template',sourcePresetRevisionId:'previous-template'})),
      save:vi.fn(async()=> 'revision-from-template'),
      preparePreset:vi.fn<NonNullable<ProjectEditorPort['preparePreset']>>(async()=>({
        status:'resolved',value:state().lights.map(({colorLinearRGB:_,colorTransformVersion:__,basePositionM:___,heightM:____,...l})=>({...l,intensityScale:0.6})),
      })),
      saveAsPreset:vi.fn<NonNullable<ProjectEditorPort['saveAsPreset']>>(async()=>({status:'missingReference',missing:['subject']})),
    };
    const vm=new EditorViewModel(h.engine,port),disconnect=vm.connect();cleanups.push(disconnect);
    await settle();h.emit(state({lifecycle:'created',previewReady:true}));vm.previewReady('session-1',1);await settle();
    return {h,port,vm,disconnect};
  }
  it.each(['missingReference','unsupportedCapability'] as const)('does not apply or save a %s result',async(status)=>{
    const {h,port,vm}=await setup(),before=structuredClone(vm.getSnapshot().drafts);
    port.preparePreset.mockResolvedValue(status==='missingReference'?{status,missing:['subject','scale']}:{status,unsupported:['maxLights']});
    await vm.applyPreset('template-v1');
    expect(h.engine.applyDraft).not.toHaveBeenCalled();expect(port.save).not.toHaveBeenCalled();
    expect(vm.getSnapshot().drafts).toEqual(before);expect(vm.getSnapshot().appliedPresetRevisionId).toBe('previous-template');
    expect(vm.getSnapshot().error).toContain(status==='missingReference'?'缺少':'不支持');
  });
  it('records provenance only after native acknowledgement, then passes it with an explicit save',async()=>{
    const {h,port,vm}=await setup();
    const applying=deferred<Awaited<ReturnType<SpatialRelightAdapter['applyDraft']>>>();
    const original=h.engine.applyDraft;
    vi.mocked(h.engine.applyDraft).mockReturnValueOnce(applying.promise);
    const pending=vm.applyPreset('template-v1');await settle();
    expect(vm.getSnapshot().drafts[0].intensityScale).toBe(1);
    expect(vm.getSnapshot().appliedPresetRevisionId).toBe('previous-template');
    expect(port.save).not.toHaveBeenCalled();
    const args=vi.mocked(h.engine.applyDraft).mock.calls[0];
    // The harness' normal implementation provides a genuine native-state-shaped acknowledgement.
    const result=await vi.mocked(original).getMockImplementation()!(...args);
    applying.resolve(result);await pending;
    expect(vm.getSnapshot().drafts[0].intensityScale).toBe(0.6);
    expect(vm.getSnapshot().appliedPresetRevisionId).toBe('template-v1');
    expect(port.save).not.toHaveBeenCalled();
    await vm.save();
    expect(port.save).toHaveBeenCalledWith(expect.objectContaining({mapId:'map-1'}),1,2,'template-v1',[]);
  });
  it('preserves prior draft and provenance when native rejects before applying',async()=>{
    const {h,port,vm}=await setup(),before=structuredClone(vm.getSnapshot().drafts);
    vi.mocked(h.engine.applyDraft).mockRejectedValueOnce(new Error('灯光参数被拒绝'));
    await vm.applyPreset('template-rejected');
    expect(vm.getSnapshot().drafts).toEqual(before);
    expect(vm.getSnapshot().appliedPresetRevisionId).toBe('previous-template');
    expect(vm.getSnapshot().error).toBe('灯光参数被拒绝');expect(port.save).not.toHaveBeenCalled();
  });
  it('ignores late preparation after disconnect without applying to a new scene',async()=>{
    const {h,port,vm,disconnect}=await setup();
    const prepared=deferred<Awaited<ReturnType<NonNullable<ProjectEditorPort['preparePreset']>>>>();
    port.preparePreset.mockReturnValue(prepared.promise);
    const pending=vm.applyPreset('template-late');await settle();disconnect();
    prepared.resolve({status:'resolved',value:[]});await pending;
    expect(h.engine.applyDraft).not.toHaveBeenCalled();expect(vm.getSnapshot().session).toBeNull();
  });
  it('invalidates a supplied reference when the native scene epoch changes',async()=>{
    const {h,port,vm}=await setup();
    vm.setTemplateReference({space:'arWorld',mapId:'map-current',originM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1],metersPerUnit:1});
    h.emit(state({sceneEpoch:2}));
    port.preparePreset.mockResolvedValue({status:'missingReference',missing:['subject']});
    await vm.applyPreset('template-v1');
    expect(port.preparePreset).toHaveBeenCalledWith('template-v1',null,expect.anything());
  });
  it('reports missing extraction reference without capturing or saving preview drafts',async()=>{
    const {h,port,vm}=await setup();
    await vm.saveAsPreset();
    expect(port.saveAsPreset).toHaveBeenCalledWith(null,undefined);
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();expect(port.save).not.toHaveBeenCalled();
    expect(vm.getSnapshot().error).toContain('主体');
  });
});

describe('EditorViewModel depth model selection', () => {
  it('uses native defaults, then switches in every preview mode while preserving lights and calibration', async () => {
    const h = await connected();
    expect(h.engine.openScene).toHaveBeenCalledWith({ projectId: 'demo', mode: 'ar', depthProfile: 'productReconstruct' });
    expect(h.vm.getSnapshot().session?.depthModel).toBe('daV2Small');
    const lights = h.vm.getSnapshot().drafts;
    for (const mode of ['camera', 'relight', 'depth', 'normals'] as const) {
      h.vm.setRenderMode(mode);
      await h.vm.setDepthModel('da3');
      expect(h.vm.getSnapshot().session?.depthModel).toBe('da3');
      expect(h.vm.getSnapshot().session?.modelState).toBe('loading');
      expect(h.vm.getSnapshot().renderMode).toBe(mode);
      expect(h.vm.getSnapshot().drafts).toEqual(lights);
      expect(h.vm.getSnapshot().session?.calibrationSelected).toBe(true);
      await h.vm.setDepthModel('daV2Small');
    }
    expect(h.engine.startScene).toHaveBeenCalledOnce();
    expect(h.engine.closeScene).not.toHaveBeenCalled();
  });

  it('waits for native selection, rejects older responses, and displays native model errors', async () => {
    const h = await connected();
    const pending = deferred<SessionState>();
    vi.mocked(h.engine.setDepthModel).mockReturnValueOnce(pending.promise);
    const changing = h.vm.setDepthModel('da3');
    expect(h.vm.getSnapshot().session?.depthModel).toBe('daV2Small');
    h.emit(state({ depthModel: 'da3', modelState: 'failed', modelMessage: 'Core ML load failed', eventSeq: 10, stateRevision: 10 }));
    pending.resolve(state({ depthModel: 'da3', modelState: 'loading', eventSeq: 2, stateRevision: 2 }));
    await changing;
    expect(h.vm.getSnapshot().session?.modelState).toBe('failed');
    expect(h.vm.getSnapshot().session?.modelMessage).toBe('Core ML load failed');
    h.emitError({ code: 'MODEL_FAILED', message: 'Unversioned duplicate', recoverable: true, sessionId: 'session-1', sceneEpoch: 1 });
    expect(h.vm.getSnapshot().error).toBeNull();
    await h.vm.setDepthModel('daV2Small');
    expect(h.vm.getSnapshot().session?.depthModel).toBe('daV2Small');
    expect(h.vm.getSnapshot().session?.modelState).toBe('loading');
    expect(h.vm.getSnapshot().session?.modelMessage).toBeUndefined();
    h.emitError({ code: 'MODEL_FAILED', message: 'Late obsolete failure', recoverable: true, sessionId: 'session-1', sceneEpoch: 1 });
    expect(h.vm.getSnapshot().error).toBeNull();
  });

  it('allows rapid A to B to A and ignores an obsolete request error', async () => {
    const h = await connected();
    const first = deferred<SessionState>(), second = deferred<SessionState>();
    vi.mocked(h.engine.setDepthModel).mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const b = h.vm.setDepthModel('da3'), a = h.vm.setDepthModel('daV2Small');
    expect(h.engine.setDepthModel).toHaveBeenCalledTimes(2);
    second.resolve(state({ depthModel: 'daV2Small', eventSeq: 4, stateRevision: 4 }));
    await a;
    first.reject(new Error('obsolete switch failure')); await b;
    expect(h.vm.getSnapshot().session?.depthModel).toBe('daV2Small');
    expect(h.vm.getSnapshot().error).toBeNull();
  });

  it('drops delayed selection results after disconnect and starts a fresh editor with native V2 default', async () => {
    const h = await connected();
    const pending = deferred<SessionState>();
    vi.mocked(h.engine.setDepthModel).mockReturnValueOnce(pending.promise);
    const changing = h.vm.setDepthModel('da3');
    cleanups.pop()!();
    vi.mocked(h.engine.openScene).mockResolvedValueOnce(state({ sessionId: 'session-2', lifecycle: 'created', previewReady: false }));
    cleanups.push(h.vm.connect()); await settle();
    pending.resolve(state({ depthModel: 'da3', eventSeq: 8, stateRevision: 8 })); await changing;
    expect(h.vm.getSnapshot().session?.sessionId).toBe('session-2');
    expect(h.vm.getSnapshot().session?.depthModel).toBe('daV2Small');
    expect(h.engine.openScene).toHaveBeenLastCalledWith({ projectId: 'demo', mode: 'ar', depthProfile: 'productReconstruct' });
  });

  it('keeps suspension authoritative while a model switch finishes', async () => {
    const h = await connected();
    const pending = deferred<SessionState>();
    vi.mocked(h.engine.setDepthModel).mockReturnValueOnce(pending.promise);
    const changing = h.vm.setDepthModel('da3');
    h.vm.setAppActive(false); await settle();
    expect(h.vm.getSnapshot().session?.lifecycle).toBe('suspended');
    pending.resolve(state({ depthModel: 'da3', lifecycle: 'suspended', modelState: 'loading', eventSeq: 8, stateRevision: 8 }));
    await changing;
    expect(h.vm.getSnapshot().session?.lifecycle).toBe('suspended');
    expect(h.vm.getSnapshot().session?.depthModel).toBe('da3');
    expect(h.engine.resumeScene).not.toHaveBeenCalled();
  });
});


describe('automatic AR depth and placement', () => {
  it('starts in light mode without calibration and retains a pending placement through depth failures', async () => {
    const h = harness();
    vi.mocked(h.engine.openScene).mockResolvedValue(state({lights:[],calibrationSelected:false,lifecycle:'created'}));
    vi.mocked(h.engine.startScene).mockResolvedValue(state({lights:[],calibrationSelected:false,geometryStatus:'stale'}));
    cleanups.push(h.vm.connect()); await settle(); h.ready(); await settle();
    expect(h.vm.getSnapshot().interactionMode).toBe('light');
    h.vm.beginPlacement('point');
    const placement = h.vm.getSnapshot().placement;
    expect(placement?.kind).toBe('point');
    h.emit(state({lights:[],calibrationSelected:false,geometryStatus:'stale',eventSeq:10,stateRevision:1}));
    h.emitError({code:'NO_PLANE',message:'Tap again',recoverable:true,sessionId:'session-1'});
    expect(h.vm.getSnapshot().placement).toEqual(placement);
    expect(h.vm.getSnapshot().interactionMode).toBe('light');
    expect(h.engine.selectCalibration).not.toHaveBeenCalled();
  });
  it('unlocks automatic selection and device depth without changing lighting drafts or their version', async () => {
    const h = await connected();
    h.emit(state({eventSeq:2,stateRevision:1,calibrationMode:'manualLocked'}));
    const drafts = h.vm.getSnapshot().drafts, seq = h.vm.getSnapshot().draftSeq;
    await h.vm.resumeAutomaticCalibration();
    expect(h.vm.getSnapshot().session?.calibrationMode).toBe('automatic');
    await h.vm.useDeviceDepth();
    expect(h.vm.getSnapshot().session?.depthSource).toBe('sceneDepth');
    expect(h.vm.getSnapshot().drafts).toEqual(drafts);
    expect(h.vm.getSnapshot().draftSeq).toBe(seq);
    expect(h.vm.getSnapshot().session?.stateRevision).toBe(1);
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
  });
});


describe('explicit DepthART technical demo profile', () => {
  it('opts in only when the technical entry requests it', async () => {
    const h = harness();
    const vm = new EditorViewModel(h.engine, undefined, {technicalDemo: true});
    cleanups.push(vm.connect()); await settle();
    expect(h.engine.openScene).toHaveBeenCalledWith({projectId: 'demo', mode: 'ar', depthProfile: 'depthartDemo'});
    expect(vm.technicalDemo).toBe(true);
  });
});


describe('atomic reconstruction selection',()=>{
  const combinations:NonNullable<Capabilities['reconstructCombinations']>=[
    {pipeline:'typegpu',model:'depthartSmall'},{pipeline:'typegpu',model:'depthartBase'},{pipeline:'typegpu',model:'depthartLarge'},
    {pipeline:'typegpuMetal',model:'depthartSmall'},{pipeline:'typegpuMetal',model:'depthartBase'},{pipeline:'typegpuMetal',model:'depthartLarge'},
    {pipeline:'coremlMetal',model:'daV2Small'},
  ];
  async function reconstructed(){
    const h=harness();
    vi.mocked(h.engine.getCapabilities).mockResolvedValue({...capabilities,models:['daV2Small','da3','depthartSmall','depthartBase','depthartLarge'],reconstructCombinations:combinations});
    const initial=state({lifecycle:'created',previewReady:false,pipeline:'typegpu',depthModel:'depthartLarge',timing:'matched',showBulbs:true,calibrationSelected:false});
    h.emit(initial);
    const vm=new EditorViewModel(h.engine,undefined,{technicalDemo:true,reconstruct:true});
    cleanups.push(vm.connect());await settle();
    h.emit({...initial,previewReady:true});vm.previewReady('session-1',1);await settle();
    return {...h,vm};
  }
  it('opts the new technical entry into reconstruction while product callers opt into the fixed product profile',async()=>{
    const h=await reconstructed();
    expect(h.engine.openScene).toHaveBeenCalledWith({projectId:'demo',mode:'ar',depthProfile:'computeReconstruct'});
    expect(h.vm.reconstruct).toBe(true);
    const normal=await connected();expect(normal.engine.openScene).toHaveBeenCalledWith({projectId:'demo',mode:'ar',depthProfile:'productReconstruct'});
  });
  it('sends supported complete options and preserves the selected DepthART weights across backend switches',async()=>{
    const h=await reconstructed(),before=h.vm.getSnapshot();
    await h.vm.setReconstruction({pipeline:'typegpuMetal'});
    expect(h.engine.setReconstruction).toHaveBeenLastCalledWith(expect.anything(),{pipeline:'typegpuMetal',model:'depthartLarge',timing:'matched',showBulbs:true});
    expect(h.vm.getSnapshot().drafts).toEqual(before.drafts);expect(h.vm.getSnapshot().draftSeq).toBe(before.draftSeq);
    await h.vm.setReconstruction({pipeline:'coremlMetal',timing:'live',showBulbs:false});
    expect(h.engine.setReconstruction).toHaveBeenLastCalledWith(expect.anything(),{pipeline:'coremlMetal',model:'daV2Small',timing:'live',showBulbs:false});
    await h.vm.setReconstruction({pipeline:'typegpu'});
    expect(h.engine.setReconstruction).toHaveBeenLastCalledWith(expect.anything(),{pipeline:'typegpu',model:'depthartLarge',timing:'live',showBulbs:false});
    expect(h.engine.setDepthModel).not.toHaveBeenCalled();expect(h.engine.applyDraft).not.toHaveBeenCalled();
  });
  it('rejects invalid pairs and keeps legacy calibration commands out of reconstruction',async()=>{
    const h=await reconstructed();
    await h.vm.setReconstruction({pipeline:'coremlMetal',model:'depthartLarge'});
    expect(h.engine.setReconstruction).not.toHaveBeenCalled();expect(h.vm.getSnapshot().error).toContain('不匹配');
    await h.vm.useDeviceDepth();await h.vm.resumeAutomaticCalibration();h.vm.setInteractionMode('calibrate');
    expect(h.engine.useDeviceDepth).not.toHaveBeenCalled();expect(h.engine.resumeAutomaticCalibration).not.toHaveBeenCalled();
    expect(h.vm.getSnapshot().interactionMode).not.toBe('calibrate');
  });
  it('keeps the previous native selection when an atomic change fails and permits retry',async()=>{
    const h=await reconstructed();
    vi.mocked(h.engine.setReconstruction!).mockRejectedValueOnce(new Error('Native import unsupported'));
    await h.vm.setReconstruction({pipeline:'typegpuMetal'});
    expect(h.vm.getSnapshot().session?.pipeline).toBe('typegpu');
    expect(h.vm.getSnapshot().error).toBe('Native import unsupported');expect(h.vm.getSnapshot().reconstructionBusy).toBe(false);
    await h.vm.setReconstruction({pipeline:'coremlMetal'});expect(h.vm.getSnapshot().session?.pipeline).toBe('coremlMetal');
  });
});

describe('product scene appearance saves', () => {
  it('flushes a just-edited global exposure and lights into the same capture', async () => {
    const h = await connected();
    expect(h.vm.getSnapshot().ambientExposure).toBe(0.50);
    expect(h.vm.getSnapshot().showBulbs).toBe(false);
    h.vm.setIntensity(2.25); h.vm.setAmbientExposure(0.85);
    await h.vm.save();
    expect(h.engine.applyDraft).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), [expect.objectContaining({intensityScale: 2.25})], 0.85);
    expect(h.vm.getSnapshot().lastSnapshot?.ambientExposure).toBe(0.85);
    h.vm.resetAmbientExposure(); await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().ambientExposure).toBe(0.50);
  });
  it('toggles bulbs independently from exposure, render mode, and model selection', async () => {
    const h = await connected(); h.vm.setRenderMode('camera');
    await h.vm.toggleBulbs();
    expect(h.engine.setSceneAppearance).toHaveBeenCalledWith(expect.anything(), {ambientExposure: 0.50, showBulbs: true});
    expect(h.vm.getSnapshot()).toMatchObject({showBulbs: true, ambientExposure: 0.50, renderMode: 'camera'});
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
    expect(h.engine.setReconstruction).not.toHaveBeenCalled();
  });
  it('restores historical exposure atomically with its historical lights', async () => {
    const h = harness();
    const port = {open: vi.fn(async () => ({projectId: 'history', revisionId: 'old', lights: state().lights, ambientExposure: 1.10})), save: vi.fn(async () => 'new')} satisfies ProjectEditorPort;
    const vm = new EditorViewModel(h.engine, port); cleanups.push(vm.connect()); await settle();
    h.emit(state({lifecycle: 'created'})); vm.previewReady('session-1', 1); await settle(); await vm.flushDrafts();
    expect(h.engine.applyDraft).toHaveBeenCalledWith(expect.anything(), expect.any(Number), expect.any(Array), 1.10);
    expect(vm.getSnapshot().ambientExposure).toBe(1.10);
  });
});

it('redraws exposure during a drag and commits a single atomic light draft on release', async () => {
  const h = await connected(); vi.useFakeTimers();
  h.vm.setAmbientExposure(0.70); await settle();
  expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.anything(), {ambientExposure: 0.70, showBulbs: false});
  await vi.advanceTimersByTimeAsync(100);
  h.vm.setAmbientExposure(0.95); await settle();
  expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.anything(), {ambientExposure: 0.95, showBulbs: false});
  expect(h.engine.applyDraft).not.toHaveBeenCalled();
  h.vm.completeAmbientExposure(0.95); await h.vm.flushDrafts();
  expect(h.engine.applyDraft).toHaveBeenCalledOnce();
  expect(h.engine.applyDraft).toHaveBeenLastCalledWith(expect.anything(), expect.any(Number), expect.any(Array), 0.95);
});

it('waits for a delayed appearance preview before committing and capturing the release value', async () => {
  const h = await connected(), blocked = deferred<void>();
  const appearance = vi.mocked(h.engine.setSceneAppearance!).getMockImplementation()!;
  vi.mocked(h.engine.setSceneAppearance!).mockImplementationOnce(async (...args) => {await blocked.promise; return appearance(...args);});
  h.vm.setAmbientExposure(0.65); await settle();
  h.vm.setAmbientExposure(1.10); const saving = h.vm.save(); await settle();
  expect(h.engine.applyDraft).not.toHaveBeenCalled();
  expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
  blocked.resolve(); await saving;
  expect(h.vm.getSnapshot().lastSnapshot?.ambientExposure).toBe(1.10);
  expect(h.engine.applyDraft).toHaveBeenCalledOnce();
});

it('ignores delayed exposure preview replies after creating a fresh scene', async () => {
  const h = await connected(), reply = deferred<SessionState>();
  vi.mocked(h.engine.setSceneAppearance!).mockReturnValueOnce(reply.promise);
  h.vm.setAmbientExposure(0.90); await settle();
  vi.mocked(h.engine.openScene).mockResolvedValueOnce(state({sessionId: 'fresh', lifecycle: 'created', lights: [], ambientExposure: 0.50}));
  await h.vm.newScene();
  expect(h.vm.getSnapshot().ambientExposure).toBe(0.50);
  h.emit(state({sessionId: 'fresh', lifecycle: 'created', lights: [], ambientExposure: 0.50}));
  h.vm.previewReady('fresh', 1); await settle();
  h.vm.setAmbientExposure(0.75); await settle();
  expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.objectContaining({sessionId: 'fresh'}), {ambientExposure: 0.75, showBulbs: false});
  reply.resolve(state({ambientExposure: 0.90, eventSeq: 10, stateRevision: 10})); await settle();
  expect(h.vm.getSnapshot().session?.sessionId).toBe('fresh');
  expect(h.vm.getSnapshot().ambientExposure).toBe(0.75);
  expect(h.engine.applyDraft).not.toHaveBeenCalled();
});

describe('product revision save coordination', () => {
  async function project() {
    const h = harness();
    const port = {open:vi.fn(async () => ({projectId:'live',projectName:'窗边人像'})), save:vi.fn(async () => 'saved-live')};
    const vm = new EditorViewModel(h.engine,port);
    cleanups.push(vm.connect()); await settle();
    h.emit(state({lifecycle:'created'})); vm.previewReady('session-1',1); await settle();
    return {h,vm,port};
  }
  it('saves an aim target change even when the emitter and orientation stay unchanged',async()=>{
    const {h,vm,port}=await project();
    await vm.save();
    expect(vm.getSnapshot().dirty).toBe(false);
    const before=vm.getSnapshot().session!;
    h.emit({...before,eventSeq:before.eventSeq+1,stateRevision:before.stateRevision+1,source:'gesture',
      lights:before.lights.map(light=>({...light,aimTarget:{x:2,y:1.6,z:-5}}))});
    expect(vm.getSnapshot().drafts[0].aimTarget).toEqual({x:2,y:1.6,z:-5});
    expect(vm.getSnapshot().dirty).toBe(true);
    await vm.save();
    expect(port.save).toHaveBeenCalledTimes(2);
  });
  it('keeps preview, selection and bulb visibility changes out of persisted versions', async () => {
    const {h,vm,port} = await project();
    expect(vm.getSnapshot().projectName).toBe('窗边人像');
    expect(await vm.save()).toBe('saved-live');
    vm.setPreviewMode('lightReference'); vm.selectLight('lamp'); await vm.toggleBulbs();
    expect(vm.getSnapshot().dirty).toBe(false);
    expect(await vm.save()).toBe('saved-live');
    expect(port.save).toHaveBeenCalledOnce();
    expect(h.engine.captureSnapshot).toHaveBeenCalledOnce();
    vm.setIntensity(2); expect(vm.getSnapshot().dirty).toBe(true);
    expect(await vm.save()).toBe('saved-live');
    expect(port.save).toHaveBeenCalledTimes(2);
    expect(vm.getSnapshot().dirty).toBe(false);
  });
  it('drains the native gesture before pending sliders and coalesces repeated saves', async () => {
    const {h,vm,port} = await project();
    const gate = deferred<SessionState>();
    h.engine.flushGestures = vi.fn(() => gate.promise);
    vm.setIntensity(2.7);
    const first = vm.save(), second = vm.save();
    expect(first).toBe(second);
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
    gate.resolve(state({eventSeq:2,stateRevision:2,source:'gesture',lights:state().lights.map(light => light.space === 'arWorld' ? {...light,basePositionM:{x:4,y:1,z:-3},pose:{...light.pose,positionM:{x:4,y:1.6,z:-3}}} : light)}));
    expect(await first).toBe('saved-live');
    expect(h.engine.applyDraft).toHaveBeenLastCalledWith(expect.anything(),expect.any(Number),[expect.objectContaining({intensityScale:2.7,pose:expect.objectContaining({positionM:{x:4,y:1.6,z:-3}})})],.5);
    expect(port.save).toHaveBeenCalledOnce();
  });
  it('cancels an unplaced lamp without making a saved empty project dirty', async () => {
    const {h,vm} = await project();
    h.emit(state({eventSeq:10,stateRevision:10,lights:[]}));
    await vm.save();
    vm.beginPlacement('spot');
    expect(vm.getSnapshot().placement?.kind).toBe('spot');
    await vm.settleInteractions();
    expect(vm.getSnapshot()).toMatchObject({dirty:false,placement:undefined,busy:false,interactionMode:'light'});
    expect(h.engine.closeScene).not.toHaveBeenCalled();
  });
  it('settles unfinished gestures and sliders before reporting transition dirtiness', async () => {
    const {h,vm} = await project(); await vm.save();
    vm.setIntensity(2.3);
    h.engine.flushGestures = vi.fn(async () => state({eventSeq:2,stateRevision:2,source:'gesture',lights:state().lights.map(light => light.space === 'arWorld' ? {...light,basePositionM:{x:4,y:1,z:-3},pose:{...light.pose,positionM:{x:4,y:1.6,z:-3}}} : light)}));
    await vm.settleInteractions();
    expect(vm.getSnapshot().dirty).toBe(true);
    expect(vm.getSnapshot().drafts[0]).toMatchObject({intensityScale:2.3,pose:{positionM:{x:4,y:1.6,z:-3}}});
    expect(h.engine.closeScene).not.toHaveBeenCalled();
  });
  it('keeps the active scene and propagates gesture settlement failure', async () => {
    const {h,vm} = await project(); await vm.save();
    const previous = vm.getSnapshot().session?.sessionId;
    h.engine.flushGestures = vi.fn(async () => {throw new Error('gesture unavailable');});
    await expect(vm.settleInteractions()).rejects.toThrow('gesture unavailable');
    expect(vm.getSnapshot()).toMatchObject({busy:false,error:'gesture unavailable',session:{sessionId:previous}});
    expect(h.engine.closeScene).not.toHaveBeenCalled();
  });
  it('creates a fresh revision when the explicitly restored version is older than project head', async () => {
    const h = harness(), port = {open:vi.fn(async () => ({projectId:'live',revisionId:'old',headRevisionId:'head',lights:state().lights})),save:vi.fn(async () => 'restored')};
    const vm = new EditorViewModel(h.engine,port); cleanups.push(vm.connect()); await settle();
    h.emit(state({lifecycle:'created'})); vm.previewReady('session-1',1); await settle(); await vm.flushDrafts();
    expect(vm.getSnapshot().dirty).toBe(true);
    expect(await vm.save()).toBe('restored'); expect(port.save).toHaveBeenCalledOnce();
    expect(vm.getSnapshot().dirty).toBe(false);
  });
});

describe('cylinder template draft isolation',()=>{
  it('retains source/member pairs after deleting a template lamp and keeps the historical revision',async()=>{
    const h=await connected();
    const cylinder={space:'arWorld' as const,center:{x:0,y:.75,z:-1},diameter:.6,height:1.5,yaw:0};
    const placement={presetRevisionId:'historical-template-v1',cylinder,lightIds:['placed-key','placed-fill'],sourceLightIds:['source-key','source-fill']};
    const original=h.vm.getSnapshot().drafts[0];
    const lights=[{...original,lightId:'placed-key'},{...original,lightId:'placed-fill',enabled:false}];
    await h.vm.applyCylinderTemplate(lights,.7,placement,'replace');
    h.vm.deleteLight('placed-key');await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().drafts.map(light=>light.lightId)).toEqual(['placed-fill']);
    expect(h.vm.getSnapshot().templatePlacements).toEqual([{...placement,lightIds:['placed-fill'],sourceLightIds:['source-fill']}]);
    expect(h.vm.getSnapshot().appliedPresetRevisionId).toBe('historical-template-v1');
    // A later delete leaves a reopenable application, without dangling member IDs.
    h.vm.deleteLight('placed-fill');await h.vm.flushDrafts();
    expect(h.vm.getSnapshot().templatePlacements).toEqual([{...placement,lightIds:[],sourceLightIds:[]}]);
  });
  it('extracts the settled unsaved draft without requiring a project revision or world-map capture',async()=>{
    const h=await connected();
    h.vm.setIntensity(2.6);
    const current=await h.vm.captureTemplateDraft();
    expect(current.lights[0].intensityScale).toBe(2.6);
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();
    current.lights[0].intensityScale=1;
    expect(h.vm.getSnapshot().drafts[0].intensityScale).toBe(2.6);
  });
  it('previews and cancels without changing lighting, ambient or selection',async()=>{
    const h=await connected(),before=h.vm.getSnapshot();
    h.engine.setTemplatePreview=vi.fn(async()=>({...before.session!,eventSeq:10,source:'template'}));
    h.engine.clearTemplatePreview=vi.fn(async()=>({...before.session!,eventSeq:11,source:'template'}));
    await h.vm.previewTemplate(before.drafts.map(light=>({...light,intensityScale:3})),1.1);
    await h.vm.clearTemplatePreview();
    expect(h.vm.getSnapshot()).toMatchObject({drafts:before.drafts,ambientExposure:before.ambientExposure,selectedLightId:before.selectedLightId,dirty:before.dirty});
    expect(h.engine.applyDraft).not.toHaveBeenCalled();
  });
  it('commits resolved lights and exposure in one acknowledgement, then records the immutable placement',async()=>{
    const h=await connected();
    const cylinder={space:'arWorld' as const,center:{x:0,y:.75,z:-1},diameter:.6,height:1.5,yaw:0};
    const placement={presetRevisionId:'template-v1',cylinder,lightIds:['placed'],sourceLightIds:['key']};
    const lights=h.vm.getSnapshot().drafts.map(light=>({...light,lightId:'placed',intensityScale:2}));
    await h.vm.applyCylinderTemplate(lights,.7,placement,'replace');
    expect(h.engine.applyDraft).toHaveBeenCalledOnce();
    expect(h.engine.applyDraft).toHaveBeenCalledWith(expect.anything(),expect.any(Number),lights,.7);
    expect(h.vm.getSnapshot()).toMatchObject({templatePlacements:[placement],appliedPresetRevisionId:'template-v1',selectedLightId:'placed',ambientExposure:.7,dirty:true});
  });
});

it('re-edits an empty template application without appending another empty placement',async()=>{
  const h=await connected();
  const placement={presetRevisionId:'ambient-v1',cylinder:{space:'arWorld' as const,center:{x:0,y:.75,z:-1},diameter:.6,height:1.5,yaw:0},lightIds:[],sourceLightIds:[]};
  await h.vm.applyCylinderTemplate([],.6,placement,'replace');
  const original=h.vm.getSnapshot().templatePlacements[0];
  const edited={...placement,cylinder:{...placement.cylinder,yaw:1}};
  await h.vm.applyCylinderTemplate([],.6,edited,'append',original);
  expect(h.vm.getSnapshot().templatePlacements).toEqual([edited]);
});
