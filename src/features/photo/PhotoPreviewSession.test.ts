import {describe, expect, it, vi} from 'vitest';
import type {Capabilities, LightDraft, LightSnapshot, SessionState, SpatialRelightAdapter} from '../../../modules/spatial-relight/src/types';
import type {PhotoLight} from '../../integration/PhotoLighting';
import {PhotoPreviewSession} from './PhotoPreviewSession';

const identity = {workspaceId: 'workspace', projectId: 'project', sourceAssetId: 'photo-asset', sourceUri: 'file:///private/photo.jpg'};
const lamp = (id: string): PhotoLight => ({id, kind: 'area', u: 0.2, v: 0.3, zPreview: 1, rgb: [1, 1, 1], intensity: 1, orientationQuat: [0, 0, 0, 1]});
function deferred<T>() {let resolve!: (value: T) => void; const promise = new Promise<T>(done => {resolve = done;}); return {promise, resolve};}
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function harness(id = 'scene', technicalDemo = false) {
  let state: SessionState = {sessionId: id, sceneEpoch: 1, eventSeq: 1, stateRevision: 1, appliedDraftSeq: 0, lifecycle: 'created', previewReady: true, viewportRevision: 1, depthModel: 'daV2Small', modelState: 'ready', tracking: 'normal', mapping: 'notAvailable', calibrationSelected: true, geometryStatus: 'valid', lights: [], canSave: true};
  const listeners = new Set<(state: SessionState) => void>();
  const emit = (patch: Partial<SessionState>) => {state = {...state, ...patch, eventSeq: state.eventSeq + 1, stateRevision: state.stateRevision + 1}; listeners.forEach(listener => listener(state)); return state;};
  let blocker: ReturnType<typeof deferred<void>> | undefined;
  const engine = {
    getCapabilities: vi.fn(async () => ({imageSupported: true} as Capabilities)),
    openScene: vi.fn(async () => state),
    closeScene: vi.fn(async () => {}),
    subscribeState: (listener: (value: SessionState) => void) => {listeners.add(listener); return () => {listeners.delete(listener);};},
    subscribeError: () => () => {},
    startScene: vi.fn(async () => emit({lifecycle: 'running', source: 'command'})),
    suspendScene: vi.fn(async () => emit({lifecycle: 'suspended', sceneEpoch: state.sceneEpoch + 1, source: 'command'})),
    resumeScene: vi.fn(async () => emit({lifecycle: 'running', source: 'command'})),
    getState: vi.fn(async () => ({...state, source: undefined})),
    setSceneAppearance: vi.fn(async (_: unknown, appearance: {showBulbs?: boolean}) => emit({...appearance, source: 'command'})),
    setDepthModel: vi.fn(async (_: unknown, depthModel: 'daV2Small' | 'da3') => emit({depthModel, sceneEpoch: state.sceneEpoch + 1, source: 'command'})),
    applyDraft: vi.fn(async (_: unknown, seq: number, drafts: LightDraft[], ambientExposure?: number) => {
      const pause = blocker; blocker = undefined; if (pause) await pause.promise;
      const lights = drafts.map(draft => ({...draft, colorLinearRGB: [1, 1, 1], colorTransformVersion: 'linear-srgb-v1'})) as LightSnapshot[];
      return {status: 'applied' as const, state: emit({lights, ambientExposure, appliedDraftSeq: seq, source: 'command'})};
    }),
    setTemplatePreview: vi.fn(async () => emit({source:'template',templatePreviewActive:true})),
    clearTemplatePreview: vi.fn(async () => emit({source:'template',templatePreviewActive:false,templateCylinder:undefined})),
    setTemplateCylinder: vi.fn(async (_:unknown, cylinder:SessionState['templateCylinder']) => emit({source:'template',templateCylinder:cylinder})),
    captureSnapshot: vi.fn(async (_: unknown, seq: number, revision: number) => ({schemaVersion: 2 as const, ambientExposure: state.ambientExposure, sourceAssetId: identity.sourceAssetId, appliedDraftSeq: seq, stateRevision: revision, createdAt: '2026-11-14T12:00:00.000Z', lights: state.lights})),
  } as unknown as SpatialRelightAdapter;
  let ui: readonly PhotoLight[] = [lamp('first'), lamp('second')];
  const changed = vi.fn((value: PhotoLight[]) => {ui = value;});
  const errors = vi.fn(), states = vi.fn();
  const owner = new PhotoPreviewSession(engine, identity, {state: states, error: errors, lights: changed, currentLights: () => ui}, {technicalDemo});
  return {engine, owner, changed, errors, states, emit, state: () => state,
    setUI: (next: readonly PhotoLight[]) => {ui = next; owner.setLights(next, false);}, ui: () => ui,
    block: () => {blocker = deferred<void>(); return blocker;},
    ready: async () => {owner.setLights(ui, false); await owner.open(); owner.previewReady(id); await turn();},
  };
}
describe('photo scene concurrency', () => {
  it('settles the authoritative cylinder without capturing a transient preview', async () => {
    const h=harness();await h.ready();
    const cylinder={space:'imageUV' as const,center:{x:0.1,y:0.2,z:-0.3},diameter:0.4,height:1,yaw:0.5};
    await h.owner.setTemplateCylinder(cylinder);
    h.engine.flushGestures=vi.fn(async () => h.emit({source:'template',templateCylinder:{...cylinder,yaw:0.9}}));
    expect(await h.owner.settleTemplateCylinder()).toMatchObject({yaw:0.9});
    expect(h.engine.flushGestures).toHaveBeenCalledOnce();
    expect(h.engine.captureSnapshot).not.toHaveBeenCalled();h.owner.dispose();
  });
  it('keeps template previews out of document drafts until explicit confirmation', async () => {
    const h=harness();await h.ready();
    const calls=vi.mocked(h.engine.applyDraft).mock.calls.length;
    const candidates=[{...lamp('candidate'),u:-1.2,aimTarget:{x:0,y:0,z:-0.35}}];
    await h.owner.setTemplatePreview(candidates,0.1);
    expect(h.state().lights.map(light=>light.lightId)).toEqual(['first','second']);
    expect(h.engine.applyDraft).toHaveBeenCalledTimes(calls);
    expect(h.changed).not.toHaveBeenCalled();
    await h.owner.clearTemplatePreview();
    expect(h.state().templatePreviewActive).toBe(false);
    expect(h.engine.applyDraft).toHaveBeenCalledTimes(calls);
    await h.owner.setTemplatePreview(candidates,0.1);
    await h.owner.applyTemplate(candidates,0.1);
    expect(h.engine.applyDraft).toHaveBeenCalledTimes(calls+1);
    expect(h.state().lights[0]).toMatchObject({lightId:'candidate',aimTarget:{x:0,y:0,z:-0.35},pose:{u:-1.2}});
    expect(h.state().ambientExposure).toBe(0.1);h.owner.dispose();
  });

  it('merges only moved fields of the changed lamp and preserves adjacent manual edits', async () => {
    const h = harness(); await h.ready();
    h.setUI([{...h.ui()[0], v: 0.8, zPreview: 1.8}, {...h.ui()[1], u: 0.9, orientationQuat: [0, 0.2, 0, Math.sqrt(0.96)]}]);
    const moved = h.state().lights.map(light => light.lightId === 'first' && light.space === 'imageUV' ? {...light, pose: {...light.pose, u: 0.6, v: 0.5}} : light);
    h.emit({lights: moved, source: 'gesture'});
    expect(h.ui()[0]).toMatchObject({u: 0.6, v: 0.8, zPreview: 1.8});
    expect(h.ui()[1]).toMatchObject({u: 0.9, orientationQuat: [0, 0.2, 0, Math.sqrt(0.96)]});
    const capture = await h.owner.capture();
    expect(capture.lights[0].pose).toMatchObject({u: 0.6, v: 0.8, zPreview: 1.8}); h.owner.dispose();
  });
  it('reapplies a gesture arriving during an old draft acknowledgement', async () => {
    const h = harness(); await h.ready();
    h.setUI([{...h.ui()[0], intensity: 3}, h.ui()[1]]);
    const blocked = h.block(), capture = h.owner.capture(); await turn();
    h.emit({source: 'gesture', lights: h.state().lights.map(light => light.lightId === 'second' && light.space === 'imageUV' ? {...light, pose: {...light.pose, u: 0.7}} : light)});
    blocked.resolve(); const result = await capture;
    expect(result.lights[0].intensityScale).toBe(3);
    expect(result.lights[1].pose).toMatchObject({u: 0.7}); h.owner.dispose();
  });
  it('keeps a gesture when React has not yet rendered its state callback', async () => {
    const h = harness(); await h.ready();
    h.changed.mockImplementationOnce(() => {});
    h.emit({source: 'gesture', lights: h.state().lights.map(light => light.lightId === 'first' && light.space === 'imageUV' ? {...light, pose: {...light.pose, u: 0.66}} : light)});
    expect(h.ui()[0].u).toBe(0.2);
    expect((await h.owner.capture()).lights[0].pose).toMatchObject({u: 0.66}); h.owner.dispose();
  });
  it('flushes same-frame props before saving and serializes model/background changes', async () => {
    const h = harness(); await h.ready();
    h.setUI([{...h.ui()[0], u: 0.81}, h.ui()[1]]);
    const save = h.owner.capture(), model = h.owner.setModel('da3');
    expect((await save).lights[0].pose).toMatchObject({u: 0.81}); await model;
    h.owner.setForeground(false); await turn(); expect(h.state().lifecycle).toBe('suspended');
    h.setUI([{...h.ui()[0], zPreview: 1.65}, h.ui()[1]]);
    h.owner.setForeground(true); await turn();
    expect(h.state().lifecycle).toBe('running'); expect(h.state().depthModel).toBe('da3');
    expect((await h.owner.capture()).lights[0].pose).toMatchObject({u: 0.81, zPreview: 1.65}); h.owner.dispose();
  });
  it('rejects late captures after disposal without reporting into the next generation', async () => {
    const h = harness('old'); await h.ready(); h.setUI([{...h.ui()[0], intensity: 2}, h.ui()[1]]);
    const blocker = h.block(), capture = h.owner.capture(); await turn();
    h.owner.dispose(); const before = h.states.mock.calls.length;
    const next = harness('new'); await next.ready();
    blocker.resolve(); await expect(capture).rejects.toThrow('已关闭');
    expect(h.states.mock.calls).toHaveLength(before); expect(next.state().sessionId).toBe('new');
    expect(h.errors.mock.calls.at(-1)?.[0]).not.toBe('照片场景已关闭'); next.owner.dispose();
  });
  it('closes an abandoned StrictMode opener before the remount opens', async () => {
    const old = harness('abandoned'), opened = deferred<SessionState>();
    vi.spyOn(old.engine, 'openScene').mockImplementationOnce(() => opened.promise);
    const opening = old.owner.open(); await turn(); old.owner.dispose();
    const next = harness('remount'), nextOpening = next.owner.open(); await turn();
    expect(next.engine.openScene).not.toHaveBeenCalled();
    opened.resolve(old.state()); await opening; await nextOpening;
    expect(old.engine.closeScene).toHaveBeenCalledWith('abandoned');
    expect(next.engine.openScene).toHaveBeenCalledOnce(); next.owner.dispose();
  });
  it('ignores a previous generation model reply after a scene has reopened', async () => {
    const old = harness('model-old'); await old.ready();
    const reply = deferred<SessionState>();
    vi.spyOn(old.engine, 'setDepthModel').mockImplementationOnce(() => reply.promise);
    const model = old.owner.setModel('da3'); await turn(); old.owner.dispose();
    const count = old.states.mock.calls.length, next = harness('model-new'); await next.ready();
    reply.resolve({...old.state(), depthModel: 'da3'}); await expect(model).rejects.toThrow('已关闭');
    expect(old.states.mock.calls).toHaveLength(count); expect(next.state().depthModel).toBe('daV2Small'); next.owner.dispose();
  });
  it('accepts an applied acknowledgement behind a newer non-editing event', async () => {
    const h = harness(); await h.ready();
    const apply = h.engine.applyDraft.bind(h.engine);
    vi.spyOn(h.engine, 'applyDraft').mockImplementationOnce(async (...args) => {
      const reply = await apply(...args);
      h.emit({source: 'system', geometryMessage: 'newer geometry event'});
      return reply;
    });
    h.setUI([{...h.ui()[0], intensity: 2.6}, h.ui()[1]]);
    expect((await h.owner.capture()).lights[0].intensityScale).toBe(2.6);
    expect(h.errors.mock.calls.at(-1)?.[0]).toBe(''); h.owner.dispose();
  });
  it('ignores a late background receipt after reopening a different scene', async () => {
    const old = harness('background-old'); await old.ready();
    const reply = deferred<SessionState>();
    vi.spyOn(old.engine, 'suspendScene').mockImplementationOnce(() => reply.promise);
    old.owner.setForeground(false); await turn(); old.owner.dispose();
    const count = old.states.mock.calls.length, next = harness('background-new'); await next.ready();
    reply.resolve({...old.state(), lifecycle: 'suspended'}); await turn();
    expect(old.states.mock.calls).toHaveLength(count); expect(next.state().lifecycle).toBe('running'); next.owner.dispose();
  });
});

it('opens the product profile and captures exposure changes made immediately before save', async () => {
  const h = harness('exposure'); await h.ready();
  expect(h.engine.openScene).toHaveBeenCalledWith(expect.objectContaining({mode: 'image', depthProfile: 'productReconstruct'}));
  h.owner.setAppearance(1.15, true, false);
  const capture = await h.owner.capture();
  expect(capture.ambientExposure).toBe(1.15);
  expect(h.state().showBulbs).toBe(true);
  expect(h.engine.setDepthModel).not.toHaveBeenCalled();
  h.owner.setAppearance(0.50, true, false);
  expect((await h.owner.capture()).ambientExposure).toBe(0.50); h.owner.dispose();
});
it('redraws body/outline/hidden without replacing drafts or starting inference', async () => {
  const h=harness('display-modes'); await h.ready();
  vi.mocked(h.engine.applyDraft).mockClear();
  for (const bulbDisplayMode of ['body','outline','hidden'] as const) {
    h.owner.setAppearance(0.5,bulbDisplayMode); await turn();
    expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.anything(),{ambientExposure:0.5,showBulbs:bulbDisplayMode === 'body',bulbDisplayMode});
  }
  expect(h.engine.applyDraft).not.toHaveBeenCalled(); expect(h.engine.setDepthModel).not.toHaveBeenCalled();
  h.owner.dispose();
});
it('commits the displayed native gesture before flushing and freezing a snapshot', async () => {
  const h=harness('gesture-flush'); await h.ready();
  const order:string[]=[];
  h.engine.flushGestures=vi.fn(async () => {
    order.push('gesture');
    return h.emit({source:'gesture',lights:h.state().lights.map(light=>light.lightId === 'first' && light.space === 'imageUV' ? {...light,pose:{...light.pose,u:0.91,zPreview:Math.fround(-0.66)}} : light)});
  });
  const capture=h.engine.captureSnapshot;
  h.engine.captureSnapshot=vi.fn(async (context,seq,revision) => {order.push('capture');return capture(context,seq,revision);});
  const result=await h.owner.capture();
  expect(order).toEqual(['gesture','capture']); expect(result.lights[0].pose).toMatchObject({u:0.91,zPreview:Math.fround(-0.66)});
  h.owner.dispose();
});
it('retains newer global exposure while an earlier lighting draft is still in flight', async () => {
  const h = harness('exposure-race'); await h.ready();
  h.owner.setAppearance(0.70, false, false);
  const block = h.block(), capture = h.owner.capture(); await turn();
  h.owner.setAppearance(0.90, false, false); block.resolve();
  expect((await capture).ambientExposure).toBe(0.90); h.owner.dispose();
});

it('redraws photo exposure during a drag without replacing light drafts, then commits on release', async () => {
  const h = harness('photo-drag'); await h.ready();
  vi.mocked(h.engine.applyDraft).mockClear();
  h.owner.setAppearance(0.75); await turn();
  expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.anything(), {ambientExposure: 0.75, showBulbs: true, bulbDisplayMode: 'body'});
  h.owner.setAppearance(1.05); await turn();
  expect(h.engine.setSceneAppearance).toHaveBeenLastCalledWith(expect.anything(), {ambientExposure: 1.05, showBulbs: true, bulbDisplayMode: 'body'});
  expect(h.engine.applyDraft).not.toHaveBeenCalled();
  await h.owner.completeAppearance(1.05);
  expect(h.engine.applyDraft).toHaveBeenCalledOnce();
  expect((await h.owner.capture()).ambientExposure).toBe(1.05); h.owner.dispose();
});

it('serializes a delayed photo preview before save and never restores the earlier exposure afterward', async () => {
  const h = harness('photo-preview-save'); await h.ready();
  const blocked = deferred<void>(), appearance = vi.mocked(h.engine.setSceneAppearance!).getMockImplementation()!;
  vi.mocked(h.engine.setSceneAppearance!).mockImplementationOnce(async (...args) => {await blocked.promise; return appearance(...args);});
  vi.mocked(h.engine.applyDraft).mockClear();
  h.owner.setAppearance(0.65); await turn();
  h.owner.setAppearance(1.10); const capture = h.owner.capture(); await turn();
  expect(h.engine.applyDraft).not.toHaveBeenCalled();
  blocked.resolve();
  expect((await capture).ambientExposure).toBe(1.10);
  expect(h.state().ambientExposure).toBe(1.10);
  expect(h.engine.applyDraft).toHaveBeenCalledOnce(); h.owner.dispose();
});

it('keeps the photo technical Demo on the original runtime and depth-model controls', async () => {
  const h = harness('photo-demo', true); await h.ready();
  expect(h.engine.openScene).toHaveBeenCalledWith({projectId: identity.projectId, sourceAssetId: identity.sourceAssetId, sourceUri: identity.sourceUri, mode: 'image'});
  h.owner.setAppearance(0.90, true); await turn();
  expect(h.engine.setSceneAppearance).not.toHaveBeenCalled();
  await h.owner.setModel('da3');
  expect(h.engine.setDepthModel).toHaveBeenCalledWith(expect.anything(), 'da3');
  expect(vi.mocked(h.engine.applyDraft).mock.calls.every(call => call.length === 3)).toBe(true);
  h.owner.dispose();
});

it('captures zero and eight enabled lamps at exposure boundaries without editing lamp values', async () => {
  const h = harness('photo-boundaries'); await h.ready();
  h.setUI([]);
  for (const exposure of [0, 0.50, 1.20]) {
    h.owner.setAppearance(exposure, false, false);
    const snapshot = await h.owner.capture();
    expect(snapshot.ambientExposure).toBe(exposure);
    expect(snapshot.lights).toEqual([]);
  }
  const eight = Array.from({length: 8}, (_, index) => ({...lamp(`lamp-${index}`), intensity: (index + 1) / 2}));
  h.setUI(eight);
  const before = await h.owner.capture();
  for (const exposure of [0, 0.50, 1.20]) {
    h.owner.setAppearance(exposure, false, false);
    const snapshot = await h.owner.capture();
    expect(snapshot.ambientExposure).toBe(exposure);
    expect(snapshot.lights).toEqual(before.lights);
    expect(h.ui()).toEqual(eight);
  }
  h.setUI([...eight, {...lamp('disabled'), enabled: false}]);
  expect((await h.owner.capture()).lights).toHaveLength(9);
  h.setUI([...eight, lamp('ninth')]);
  await expect(h.owner.capture()).rejects.toThrow('最多 8');
  h.owner.dispose();
});
