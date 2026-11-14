import {describe, expect, it, vi} from 'vitest';
import type {Capabilities, LightDraft, LightSnapshot, SessionState, SpatialRelightAdapter} from '../../../modules/spatial-relight/src/types';
import type {PhotoLight} from '../../integration/PhotoLighting';
import {PhotoPreviewSession} from './PhotoPreviewSession';

const identity = {workspaceId: 'workspace', projectId: 'project', sourceAssetId: 'photo-asset', sourceUri: 'file:///private/photo.jpg'};
const lamp = (id: string): PhotoLight => ({id, kind: 'area', u: 0.2, v: 0.3, zPreview: 1, rgb: [1, 1, 1], intensity: 1, orientationQuat: [0, 0, 0, 1]});
function deferred<T>() {let resolve!: (value: T) => void; const promise = new Promise<T>(done => {resolve = done;}); return {promise, resolve};}
const turn = () => new Promise<void>(resolve => setTimeout(resolve, 0));
function harness(id = 'scene') {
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
    setDepthModel: vi.fn(async (_: unknown, depthModel: 'daV2Small' | 'da3') => emit({depthModel, sceneEpoch: state.sceneEpoch + 1, source: 'command'})),
    applyDraft: vi.fn(async (_: unknown, seq: number, drafts: LightDraft[]) => {
      const pause = blocker; blocker = undefined; if (pause) await pause.promise;
      const lights = drafts.map(draft => ({...draft, colorLinearRGB: [1, 1, 1], colorTransformVersion: 'linear-srgb-v1'})) as LightSnapshot[];
      return {status: 'applied' as const, state: emit({lights, appliedDraftSeq: seq, source: 'command'})};
    }),
    captureSnapshot: vi.fn(async (_: unknown, seq: number, revision: number) => ({schemaVersion: 2 as const, sourceAssetId: identity.sourceAssetId, appliedDraftSeq: seq, stateRevision: revision, createdAt: '2026-11-14T12:00:00.000Z', lights: state.lights})),
  } as unknown as SpatialRelightAdapter;
  let ui: readonly PhotoLight[] = [lamp('first'), lamp('second')];
  const changed = vi.fn((value: PhotoLight[]) => {ui = value;});
  const errors = vi.fn(), states = vi.fn();
  const owner = new PhotoPreviewSession(engine, identity, {state: states, error: errors, lights: changed, currentLights: () => ui});
  return {engine, owner, changed, errors, states, emit, state: () => state,
    setUI: (next: readonly PhotoLight[]) => {ui = next; owner.setLights(next, false);}, ui: () => ui,
    block: () => {blocker = deferred<void>(); return blocker;},
    ready: async () => {owner.setLights(ui, false); await owner.open(); owner.previewReady(id); await turn();},
  };
}
describe('photo scene concurrency', () => {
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
