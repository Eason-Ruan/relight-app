import type {BulbDisplayMode, DepthModel, NativeError, SceneContext, SessionState, SpatialRelightAdapter, TemplateCylinder, TemplateTool} from '../../../modules/spatial-relight/src/types';
import type {LightingSnapshotDTO} from '../../core/models/lighting';
import {adaptNativeSnapshot} from '../../infrastructure/native/NativeSnapshotAdapter';
import type {PhotoLight} from '../../integration/PhotoLighting';
import {photoNativeDrafts} from './photoNativeDrafts';

type Identity = {workspaceId: string; projectId: string; sourceAssetId: string; sourceUri: string};
type Listeners = {state(value: SessionState | null): void; error(value: string): void; lights(value: PhotoLight[]): void; currentLights(): readonly PhotoLight[]; currentAmbientExposure?(): number; currentShowBulbs?(): boolean; currentBulbDisplayMode?(): BulbDisplayMode};
const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);
let sceneWork: Promise<void> = Promise.resolve();

/** Each mount owns one generation. No mutable operation state is reused by a later scene. */
export class PhotoPreviewSession {
  private templateActive = false;
  private disposed = false;
  private state: SessionState | null = null;
  private lights: PhotoLight[] = [];
  private ambientExposure = 0.50;
  private bulbDisplayMode: BulbDisplayMode = 'body';
  private appearanceKnown = false;
  private appearanceVersion = 0;
  private lastInput: readonly PhotoLight[] | null = null;
  private draftVersion = 0;
  private appliedVersion = -1;
  private draftSeq = 0;
  private requestSeq = 0;
  private queue: Promise<unknown> = Promise.resolve();
  private opening: Promise<void> = Promise.resolve();
  private ownedId: string | null = null;
  private unsubscribers: (() => void)[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private foreground = true;
  private viewportReady = false;

  constructor(private readonly engine: SpatialRelightAdapter, private readonly identity: Identity, private readonly listeners: Listeners, private readonly options: {technicalDemo?: boolean} = {}) {}
  open(): Promise<void> {
    this.unsubscribers = [this.engine.subscribeState(next => this.receive(next, next.source !== 'command' && next.source !== 'template')),
      this.engine.subscribeError(error => {if (!this.disposed && error.sessionId === this.ownedId && (!error.sceneEpoch || error.sceneEpoch >= (this.state?.sceneEpoch ?? 0))) this.listeners.error(error.message);})];
    this.opening = sceneWork.catch(() => {}).then(async () => {
      if (this.disposed) return;
      const capabilities = await this.engine.getCapabilities();
      if (this.disposed) return;
      if (!capabilities.imageSupported) throw new Error('当前开发构建不支持照片补光，请安装最新 iOS 开发版本');
      const state = await this.engine.openScene({projectId: this.identity.projectId, sourceAssetId: this.identity.sourceAssetId, sourceUri: this.identity.sourceUri, mode: 'image', ...(!this.options.technicalDemo ? {depthProfile: 'productReconstruct' as const} : {})});
      this.ownedId = state.sessionId;
      if (this.disposed) {await this.engine.closeScene(state.sessionId); this.ownedId = null; return;}
      this.state = state; this.draftSeq = state.appliedDraftSeq; this.listeners.state(state);
    }).catch(error => this.report(error));
    sceneWork = this.opening;
    return this.opening;
  }
  dispose(): void {
    this.disposed = true; ++this.appearanceVersion; clearTimeout(this.timer); this.unsubscribers.forEach(off => off());
    sceneWork = this.opening.then(async () => {if (this.ownedId) await this.engine.closeScene(this.ownedId);}).catch(() => {});
  }
  setLights(lights: readonly PhotoLight[], schedule = true): void {
    if (this.disposed || lights === this.lastInput) return;
    this.lastInput = lights;
    if (equal(this.lights, lights)) {if (schedule && this.appliedVersion !== this.draftVersion) this.scheduleFlush(); return;}
    this.lights = lights.map(light => ({...light})); ++this.draftVersion;
    if (schedule) this.scheduleFlush();
  }
  setAppearance(ambientExposure: number, display: boolean | BulbDisplayMode = this.bulbDisplayMode, preview = true): void {
    if (this.disposed || this.options.technicalDemo || !Number.isFinite(ambientExposure)) return;
    const next = Math.round(Math.max(0, Math.min(1.20, ambientExposure)) * 20) / 20;
    const bulbDisplayMode = typeof display === 'boolean' ? display ? 'body' : 'hidden' : display;
    const exposureChanged = next !== this.ambientExposure, bulbsChanged = !this.appearanceKnown || bulbDisplayMode !== this.bulbDisplayMode;
    if (exposureChanged) {clearTimeout(this.timer); this.ambientExposure = next; ++this.draftVersion;}
    this.bulbDisplayMode = bulbDisplayMode;
    this.appearanceKnown = true;
    if ((preview && exposureChanged) || bulbsChanged) {
      const version = ++this.appearanceVersion;
      void this.enqueue(async () => {
        if (version !== this.appearanceVersion) return;
        if (this.engine.setSceneAppearance) this.acknowledge(await this.engine.setSceneAppearance(this.context(), {ambientExposure: this.ambientExposure, showBulbs: this.bulbDisplayMode === 'body', bulbDisplayMode: this.bulbDisplayMode}));
      }).catch(error => this.report(error));
    }
  }
  completeAppearance(ambientExposure: number): Promise<void> {
    this.setAppearance(ambientExposure, this.bulbDisplayMode, false);
    clearTimeout(this.timer);
    return this.enqueue(() => this.flush());
  }
  private scheduleFlush(): void {
    if (this.templateActive) return;
    clearTimeout(this.timer); this.timer = setTimeout(() => {void this.enqueue(() => this.flush()).catch(error => this.report(error));}, 45);
  }
  private syncLatest(): void {this.setLights(this.listeners.currentLights(), false); this.setAppearance(this.listeners.currentAmbientExposure?.() ?? this.ambientExposure, this.listeners.currentBulbDisplayMode?.() ?? this.listeners.currentShowBulbs?.() ?? this.bulbDisplayMode, false);}
  private assertLive(): void {if (this.disposed) throw new Error('照片场景已关闭');}
  private context(): SceneContext {
    this.assertLive();
    if (!this.state) throw new Error('照片场景尚未就绪');
    return {sessionId: this.state.sessionId, sceneEpoch: this.state.sceneEpoch, requestId: `photo-${++this.requestSeq}`};
  }
  viewError(error: NativeError): void {
    if (!this.disposed && error.sessionId === this.ownedId && (error.sceneEpoch ?? 0) >= (this.state?.sceneEpoch ?? 0)) this.listeners.error(error.message);
  }
  private report(error: unknown): void {if (!this.disposed) this.listeners.error(errorMessage(error));}
  private acknowledge(next: SessionState, appliedSeq?: number): SessionState {
    this.assertLive();
    if (!this.state || next.sessionId !== this.ownedId || next.sceneEpoch < this.state.sceneEpoch) throw new Error('照片场景回执已过期');
    // A newer model/geometry event may arrive before this promise response.
    // Keep that state and still acknowledge a matching session/epoch/draft.
    this.receive(next, appliedSeq === undefined);
    if (appliedSeq !== undefined && (next.appliedDraftSeq < appliedSeq || this.state.appliedDraftSeq < appliedSeq)) throw new Error('照片灯光更新尚未确认');
    return this.state;
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.queue.catch(() => {}).then(async () => {this.assertLive(); await this.opening; this.assertLive(); return operation();});
    this.queue = next; return next;
  }
  private receive(next: SessionState, mergeGeometry = false): boolean {
    const previous = this.state;
    if (this.disposed || !previous || next.sessionId !== this.ownedId || next.sceneEpoch < previous.sceneEpoch ||
      (next.sceneEpoch === previous.sceneEpoch && (next.eventSeq < previous.eventSeq || next.stateRevision < previous.stateRevision))) return false;
    if (next.sceneEpoch > previous.sceneEpoch) this.appliedVersion = -1;
    if (mergeGeometry && next.sceneEpoch === previous.sceneEpoch) {
      this.syncLatest();
      const oldLights = new Map(previous.lights.map(light => [light.lightId, light]));
      const nextLights = new Map(next.lights.map(light => [light.lightId, light]));
      let changed = false;
      this.lights = this.lights.map(light => {
        const before = oldLights.get(light.id), after = nextLights.get(light.id);
        if (!before || !after || before.space !== 'imageUV' || after.space !== 'imageUV') return light;
        const merged = {...light};
        // A move changes only u/v; aim changes only quaternion. Pending edits to any
        // other lamp or field survive the native event's full-state envelope.
        for (const field of ['u', 'v', 'zPreview', 'orientationQuat'] as const) {
          const current = field === 'orientationQuat' ? light.orientationQuat ?? [0, 0, 0, 1] : light[field];
          if (!equal(before.pose[field], after.pose[field]) && equal(current, before.pose[field])) {
            if (field === 'orientationQuat') merged.orientationQuat = after.pose.orientationQuat;
            else merged[field] = after.pose[field];
            changed = true;
          }
        }
        if (!equal(before.aimTarget,after.aimTarget) && equal(light.aimTarget,before.aimTarget)) {
          merged.aimTarget=after.aimTarget;changed=true;
        }
        return merged;
      });
      if (changed) {++this.draftVersion; this.listeners.lights(this.lights); this.scheduleFlush();}
    }
    this.state = next; this.draftSeq = Math.max(this.draftSeq, next.appliedDraftSeq); this.listeners.state(next);
    if (next.modelState === 'failed' || next.lifecycle === 'failed') this.listeners.error(next.modelMessage || next.message || '照片场景加载失败');
    return true;
  }
  private async flush(): Promise<void> {
    this.assertLive();
    if (this.templateActive) return;
    this.syncLatest();
    while (this.state?.lifecycle === 'running' && this.appliedVersion !== this.draftVersion) {
      if (this.lights.filter(light => light.enabled !== false).length > 8) throw new Error('请先选择最多 8 盏启用的灯光');
      const target = this.draftVersion;
      const sentSeq = ++this.draftSeq;
      const result = await this.engine.applyDraft(this.context(), sentSeq, photoNativeDrafts(this.lights), ...(!this.options.technicalDemo ? [this.ambientExposure] : []));
      this.assertLive();
      if (result.status !== 'applied') throw new Error('照片灯光更新已过期，请重试');
      this.acknowledge(result.state, sentSeq);
      this.appliedVersion = target;
      if (this.state?.modelState !== 'failed') this.listeners.error('');
      // A native gesture can update this.lights while the command is in flight.
      // It is retained and reapplied by the next iteration.
    }
  }
  previewReady(sessionId: string): void {
    if (this.disposed || sessionId !== this.ownedId) return;
    this.viewportReady = true;
    void this.enqueue(() => this.reconcileActivity()).catch(error => this.report(error));
  }
  setForeground(active: boolean): void {
    this.foreground = active;
    void this.enqueue(() => this.reconcileActivity()).catch(error => this.report(error));
  }
  private async reconcileActivity(): Promise<void> {
    if (!this.state) return;
    if (!this.foreground && this.state.lifecycle === 'running') {
      const next = await this.engine.suspendScene(this.context()); this.acknowledge(next);
    } else if (this.foreground && this.state.lifecycle === 'suspended') {
      const next = await this.engine.resumeScene(this.context()); this.acknowledge(next);
    } else if (this.foreground && this.viewportReady && this.state.lifecycle === 'created') {
      const next = await this.engine.startScene(this.context()); this.acknowledge(next);
    }
    await this.flush();
  }
  settleTemplateCylinder(): Promise<TemplateCylinder | undefined> {
    return this.enqueue(async () => {
      const next=this.engine.flushGestures ? await this.engine.flushGestures(this.context()):await this.engine.getState(this.context());
      return this.acknowledge(next).templateCylinder;
    });
  }
  setTemplateTool(tool: TemplateTool): Promise<void> {
    return this.enqueue(async () => {
      if (!this.engine.setTemplateTool) throw new Error('请更新原生模块以使用布光模板');
      this.acknowledge(await this.engine.setTemplateTool(this.context(), tool));
    });
  }
  setTemplateCylinder(cylinder: TemplateCylinder | null): Promise<void> {
    return this.enqueue(async () => {
      if (!this.engine.setTemplateCylinder) throw new Error('请更新原生模块以使用布光模板');
      this.acknowledge(await this.engine.setTemplateCylinder(this.context(), cylinder));
    });
  }
  placeTemplateCylinder(): Promise<void> {
    return this.enqueue(async () => {
      if (!this.engine.placeTemplateCylinder || !this.state) throw new Error('请更新原生模块以使用布光模板');
      this.acknowledge(await this.engine.placeTemplateCylinder(this.context(), {x:0.5,y:0.5}, this.state.viewportRevision));
    });
  }
  faceTemplateCylinderCamera(): Promise<TemplateCylinder | undefined> {
    return this.enqueue(async () => {
      if (!this.engine.faceTemplateCylinderCamera) throw new Error('请更新原生模块以使用布光模板');
      return this.acknowledge(await this.engine.faceTemplateCylinderCamera(this.context())).templateCylinder;
    });
  }
  setTemplatePreview(lights: readonly PhotoLight[], ambientExposure: number): Promise<void> {
    this.templateActive = true; clearTimeout(this.timer);
    return this.enqueue(async () => {
      if (!this.engine.setTemplatePreview) throw new Error('请更新原生模块以使用布光模板');
      this.acknowledge(await this.engine.setTemplatePreview(this.context(), {lights:photoNativeDrafts(lights),ambientExposure}));
    });
  }
  clearTemplatePreview(): Promise<void> {
    return this.enqueue(async () => {
      try {if (this.engine.clearTemplatePreview) this.acknowledge(await this.engine.clearTemplatePreview(this.context()));}
      finally {this.templateActive = false;}
    });
  }
  applyTemplate(lights: readonly PhotoLight[], ambientExposure: number): Promise<void> {
    clearTimeout(this.timer);
    return this.enqueue(async () => {
      const sequence=++this.draftSeq;
      const result=await this.engine.applyDraft(this.context(),sequence,photoNativeDrafts(lights),ambientExposure);
      if (result.status!=='applied') throw new Error('模板更新已过期，请重试');
      this.acknowledge(result.state,sequence);
      this.lights=lights.map(light=>({...light}));this.ambientExposure=ambientExposure;
      this.lastInput=lights;++this.draftVersion;this.appliedVersion=this.draftVersion;this.templateActive=false;
    });
  }
  bringLightIntoView(id: string): Promise<void> {
    return this.enqueue(async () => {
      if (!this.engine.bringLightIntoView) throw new Error('请更新原生模块以移回灯光');
      this.receive(await this.engine.bringLightIntoView(this.context(), id), true);
    });
  }
  setModel(model: DepthModel): Promise<void> {
    return this.enqueue(async () => {
      if (this.state?.lifecycle !== 'running') throw new Error('请等待照片预览就绪后切换模型');
      await this.flush();
      const next = await this.engine.setDepthModel(this.context(), model); this.assertLive();
      this.acknowledge(next);
      this.appliedVersion = -1; await this.flush();
    });
  }
  capture(): Promise<LightingSnapshotDTO> {
    clearTimeout(this.timer);
    // Caller invokes setLights with this render's props before capture is queued.
    return this.enqueue(async () => {
      if (!this.foreground || this.state?.lifecycle !== 'running') throw new Error('请等待照片预览就绪');
      if (this.engine.flushGestures) this.receive(await this.engine.flushGestures(this.context()), true);
      await this.flush();
      const observed = await this.engine.getState(this.context()); this.assertLive();
      this.receive(observed, true);
      const current = this.acknowledge(observed);
      if (!current.canSave) throw new Error(current.geometryMessage || current.modelMessage || '照片几何正在准备，请稍后保存');
      if (this.appliedVersion !== this.draftVersion) await this.flush();
      const expectedDraftSeq = this.draftSeq, expectedStateRevision = this.state!.stateRevision;
      const capture = await this.engine.captureSnapshot(this.context(), expectedDraftSeq, expectedStateRevision); this.assertLive();
      if (!this.foreground) throw new Error('照片场景已进入后台，请返回后重新保存');
      if (capture.sourceAssetId !== this.identity.sourceAssetId) throw new Error('照片快照来源与当前项目不一致');
      if (this.appliedVersion !== this.draftVersion) throw new Error('保存期间灯光发生更改，请重新保存');
      return adaptNativeSnapshot(capture, undefined, {...this.identity, expectedDraftSeq, expectedStateRevision});
    });
  }
}
