import {pruneTemplatePlacements} from './templatePlacements';
import type {CylinderReference,TemplatePlacement} from '../../core/models/cylinderTemplate';
import type {SceneReferenceDTO,TranslationResultDTO} from '../../core/models/lighting';
import type {SavePresetOptionsDTO} from '../preset/models/contracts';
import {validateSceneReference} from '../../core/models/validation';
import type { ProjectEditorPort } from './ProjectEditorPort';
import type { CapturedSnapshot, Capabilities, DepthModel, ReconstructionOptions, InteractionMode, LightDraft, LightKind, SceneMetrics, Quaternion, NativeError, RenderMode, SceneContext, SessionState, SpatialRelightAdapter } from '../../../modules/spatial-relight/src/types';
import { ObservableViewModel } from '../../shared/ObservableViewModel';
import { hexToLinearRGB, linearRGBToHex } from '../../shared/color';

export interface EditorSnapshot {
  projectName: string;
  templatePlacements: readonly TemplatePlacement[];
  dirty: boolean;
  phase: 'idle' | 'loading' | 'unsupported' | 'ready' | 'error';
  capabilities: Capabilities | null;
  session: SessionState | null;
  drafts: LightDraft[];
  draftSeq: number;
  selectedLightId?: string;
  placement?: { lightId: string; kind: LightKind };
  metrics?: SceneMetrics;
  renderMode: RenderMode;
  ambientExposure: number;
  showBulbs: boolean;
  interactionMode: InteractionMode;
  busy: boolean;
  applying: boolean;
  reconstructionBusy: boolean;
  error: string | null;
  notice: string | null;
  colorHex: string;
  lastSnapshot: CapturedSnapshot | null;
  restoring: boolean;
  restorationPending: boolean;
  appliedPresetRevisionId?:string;
  savedRevisionId?: string;
  referenceImageUri?: string;
}
const initialSnapshot = (): EditorSnapshot => ({
  projectName: '', templatePlacements: [], dirty: false, phase: 'idle', capabilities: null, session: null, drafts: [], draftSeq: 0,
  renderMode: 'relight', ambientExposure: 0.50, showBulbs: false, interactionMode: 'light', busy: false, applying: false,
  reconstructionBusy: false, error: null, notice: null, colorHex: '#FFE0B8', lastSnapshot: null, restoring: false, restorationPending: false,
});
function draftsFrom(state: SessionState): LightDraft[] {
  return state.lights.map(({colorLinearRGB, colorTransformVersion, basePositionM, heightM, ...draft}) => draft);

}
/** Persisted lighting only: display mode, selection and native observation counters are transient. */
function lightingFingerprint(lights: LightDraft[], ambientExposure: number): string {
  return JSON.stringify({ambientExposure, lights: lights.map(light => ({
    lightId:light.lightId, space:light.space, pose:light.pose, aimTarget:light.aimTarget, enabled:light.enabled !== false,
    kind:light.kind ?? 'point', colorMode:light.colorMode,
    color:light.colorMode === 'temperature' ? light.colorTemperatureK : light.colorInputRGB,
    intensityScale:light.intensityScale, areaWidth:light.areaWidth, areaHeight:light.areaHeight,
    softness:light.softness, coneAngleDeg:light.coneAngleDeg,
  }))});
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error && 'message' in error) return String(error.message);
  return '操作失败，请重试。';
}

/** Coordinates native state; an optional port commits captured results to the project service. */
export class EditorViewModel extends ObservableViewModel<EditorSnapshot> {
  private savedPlacements = '[]';
  private savedLighting: string | null = null;
  private historicalRestore = false;
  private savedPresetRevisionId?: string;
  private saveWork: Promise<string | null> | null = null;
  private restorationLights: LightDraft[] | null = null;
  private restorationExposure: number | null = null;
  private restorationTargetSeq: number | null = null;
  private templateReference:SceneReferenceDTO|null=null;
  private projectId = "demo";
  private generation = 0;
  private sceneGeneration = 0;
  private requestSequence = 0;
  private modelRequestSequence = 0;
  private preferredDepthARTModel?: DepthModel;
  private unsubscribe: (() => void)[] = [];
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private appearanceWork: Promise<void> | null = null;
  private appearanceVersion = 0;
  private active = true;
  private colorInputDirty = false;
  private viewReadySessionId: string | null = null;
  private startingSessionId: string | null = null;
  private sceneCreationSettled: Promise<void> = Promise.resolve();
  private activityWork: Promise<void> = Promise.resolve();

  constructor(private readonly engine: SpatialRelightAdapter, private readonly projectPort?: ProjectEditorPort,
              private readonly options: {technicalDemo?: boolean; reconstruct?: boolean} = {}) { super(initialSnapshot()); }
  get technicalDemo(): boolean { return this.options.technicalDemo === true; }
  get reconstruct(): boolean { return this.technicalDemo && this.options.reconstruct === true; }

  private patch(patch: Partial<EditorSnapshot>): void {
    const next = {...this.snapshot, ...patch};
    next.dirty = this.historicalRestore || JSON.stringify(next.templatePlacements) !== this.savedPlacements || (this.savedLighting !== null && next.appliedPresetRevisionId !== this.savedPresetRevisionId) || (this.savedLighting !== null && lightingFingerprint(next.drafts, next.ambientExposure) !== this.savedLighting);
    this.publish(next);
  }
  private openedLighting(opened: Awaited<ReturnType<ProjectEditorPort['open']>>): void {
    this.savedPresetRevisionId = opened.sourcePresetRevisionId;
    this.savedPlacements = JSON.stringify(opened.templatePlacements ?? []);
    this.savedLighting = lightingFingerprint(opened.lights ?? [], opened.ambientExposure ?? .50);
    this.historicalRestore = !!opened.revisionId && !!opened.headRevisionId && opened.revisionId !== opened.headRevisionId;
    this.patch({projectName: opened.projectName ?? '', templatePlacements: opened.templatePlacements ?? [], dirty:this.historicalRestore});
  }
  private context(): SceneContext {
    const session = this.snapshot.session;
    if (!session) throw new Error('场景尚未创建。');
    return { sessionId: session.sessionId, sceneEpoch: session.sceneEpoch, requestId: `ui-${++this.requestSequence}` };
  }
  private matches(context: SceneContext): boolean {
    const state = this.snapshot.session;
    return state?.sessionId === context.sessionId && state.sceneEpoch === context.sceneEpoch;
  }

  /** The returned cleanup owns exactly this mount, including an unfinished openScene. */
  connect(): () => void {
    const generation = ++this.generation;
    this.unsubscribe.forEach((unsubscribe) => unsubscribe());
    this.unsubscribe = [
      this.engine.subscribeState((state) => { if (generation === this.generation) this.receive(state); }),
      this.engine.subscribeError((error) => { if (generation === this.generation) this.onNativeError(error); }),
    ];
    if (this.engine.subscribeMetrics) {
      this.unsubscribe.push(this.engine.subscribeMetrics((metrics) => {
        const session = this.snapshot.session;
        if (generation === this.generation && session?.sessionId === metrics.sessionId &&
            session.sceneEpoch === metrics.sceneEpoch && metrics.eventSeq > (this.snapshot.metrics?.eventSeq ?? -1)) {
          this.patch({metrics});
        }
      }));
    }
    void this.initialize(generation);
    return () => {
      if (generation !== this.generation) return;
      ++this.generation;
      ++this.sceneGeneration;
      ++this.appearanceVersion;
      this.appearanceWork = null;
      this.unsubscribe.forEach((unsubscribe) => unsubscribe());
      this.unsubscribe = [];
      this.cancelDraftTimer();
      const session = this.snapshot.session;
      this.draining = null;
      this.restorationLights = null;
      this.restorationExposure = null;
      this.templateReference=null;
      this.restorationTargetSeq = null;
      this.colorInputDirty = false;
      this.viewReadySessionId = null;
      this.startingSessionId = null;
      this.patch({ ...initialSnapshot(), capabilities: this.snapshot.capabilities, lastSnapshot: this.snapshot.lastSnapshot });
      if (session) void this.engine.closeScene(session.sessionId).catch(() => undefined);
    };
  }
  private async initialize(generation: number): Promise<void> {
    this.patch({ phase: 'loading', busy: true, error: null });
    try {
      const capabilities = await this.engine.getCapabilities();
      if (generation !== this.generation) return;
      this.patch({ capabilities });
      if (this.projectPort) {
        const opened = await this.projectPort.open();
        if (generation !== this.generation) return;
        this.openedLighting(opened);
        this.projectId = opened.projectId;
        this.restorationLights = opened.lights ?? null;
        this.restorationExposure = opened.ambientExposure ?? 0.50;
        this.patch({ appliedPresetRevisionId:opened.sourcePresetRevisionId,savedRevisionId: opened.revisionId, referenceImageUri: opened.referenceImageUri, restorationPending: !!opened.lights });
        await this.createScene(generation, opened.mapId);
        return;
      }
      let archiveError: string | null = null;
      try {
        const lastSnapshot = await this.engine.getLastDemoSnapshot();
        if (generation !== this.generation) return;
        this.patch({ lastSnapshot });
      } catch (error) {
        if (generation !== this.generation) return;
        archiveError = `读取演示存档失败：${errorMessage(error)}`;
      }
      await this.createScene(generation);
      if (archiveError && generation === this.generation) this.patch({ error: archiveError });
    } catch (error) {
      if (generation === this.generation) this.patch({ phase: 'error', busy: false, error: errorMessage(error) });
    }
  }

  private async createScene(generation: number, mapId?: string): Promise<void> {
    const sceneGeneration = ++this.sceneGeneration;
    ++this.appearanceVersion;
    this.appearanceWork = null;
    this.restorationTargetSeq = null;
    this.templateReference=null;
    const old = this.snapshot.session;
    let oldClosed = !old;
    const previousCreation = this.sceneCreationSettled;
    let releaseCreation!: () => void;
    this.sceneCreationSettled = new Promise<void>((resolve) => { releaseCreation = resolve; });
    this.cancelDraftTimer();
    this.draining = null;
    this.colorInputDirty = false;
    this.viewReadySessionId = null;
    this.startingSessionId = null;
    this.patch({ session: null, drafts: [], draftSeq: 0, selectedLightId: undefined, placement: undefined, metrics: undefined, applying: false, reconstructionBusy:false, busy: true, phase: 'loading', error: null, notice: null, restoring: !!mapId, interactionMode: 'light' });
    try {
      // The native host runs one opener at a time. An abandoned open must close
      // its late result before a StrictMode remount can create another runtime.
      await previousCreation;
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      if (old) { await this.engine.closeScene(old.sessionId); oldClosed = true; }
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      // 'demo' identifies this harness only; it is not a persisted Project record.
      const opened = await this.engine.openScene({ projectId: this.projectId, mode: 'ar', ...(this.technicalDemo ? {depthProfile: this.reconstruct ? 'computeReconstruct' as const : 'depthartDemo' as const} : {depthProfile:'productReconstruct' as const}), ...(mapId ? { mapId } : {}) });
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) {
        await this.engine.closeScene(opened.sessionId);
        return;
      }
      this.patch({ ambientExposure: this.restorationExposure ?? opened.ambientExposure ?? 0.50, showBulbs: opened.showBulbs ?? false, session: opened, drafts: draftsFrom(opened), selectedLightId: opened.lights[0]?.lightId, draftSeq: opened.appliedDraftSeq });
      if (!this.restorationLights) this.restorationExposure = null;
      this.patch(this.snapshot.capabilities?.arSupported
        ? { notice: '正在绑定原生预览…' }
        : { phase: 'unsupported', busy: false, notice: 'AR 补光需要支持 ARKit 的真实 iPhone。当前已绑定原生预览；模拟器无法提供相机和空间追踪。' });
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ phase: 'error', busy: false, error: errorMessage(error), ...(!oldClosed && old ? { session: old, drafts: draftsFrom(old), draftSeq: old.appliedDraftSeq } : {}) });
    } finally {
      releaseCreation();
    }
  }
  readonly newScene = async (): Promise<void> => {
    if (this.snapshot.busy || !this.snapshot.capabilities?.arSupported) return;
    this.restorationLights = null;this.restorationExposure=0.50;this.restorationTargetSeq=null;this.patch({restorationPending:false,appliedPresetRevisionId:undefined});
    await this.createScene(this.generation);
  };
  readonly restoreLatest = async (revisionId?: string): Promise<void> => {
    if (this.projectPort) {
      if (this.snapshot.busy || !this.snapshot.capabilities?.arSupported) return;
      const generation=this.generation;
      this.patch({busy:true,error:null});
      try {
        const opened=await this.projectPort.open(revisionId);
        if(generation!==this.generation)return;
        this.openedLighting(opened);
        this.restorationLights=opened.lights??null;
        this.restorationExposure=opened.ambientExposure??0.50;
        this.patch({appliedPresetRevisionId:opened.sourcePresetRevisionId,savedRevisionId:opened.revisionId,referenceImageUri:opened.referenceImageUri,restorationPending:!!opened.lights});
        await this.createScene(generation,opened.mapId);
      } catch(error) {if(generation===this.generation)this.patch({busy:false,error:errorMessage(error)});}
      return;
    }
    if (this.snapshot.busy || !this.snapshot.lastSnapshot || !this.snapshot.capabilities?.arSupported) return;
    await this.createScene(this.generation, this.snapshot.lastSnapshot.mapId);
  };

  /** Native events and promise responses share one ordering gate. */
  private receive(next: SessionState): void {
    const current = this.snapshot.session;
    if (!current || current.sessionId !== next.sessionId || next.sceneEpoch < current.sceneEpoch) return;
    const epochChanged = next.sceneEpoch > current.sceneEpoch;
    if (!epochChanged) {
      const newerEvent = next.eventSeq >= current.eventSeq;
      const newerLights = next.stateRevision >= current.stateRevision && next.appliedDraftSeq >= current.appliedDraftSeq;
      if (!newerLights && !newerEvent) return;
      const editing = newerLights ? next : current;
      const observation = newerEvent ? next : current;
      next = {...observation, lights: editing.lights, stateRevision: editing.stateRevision,
        appliedDraftSeq: editing.appliedDraftSeq, ambientExposure: editing.ambientExposure, source: newerLights ? next.source : undefined};
    }
    const draftsAccepted = epochChanged || next.appliedDraftSeq >= this.snapshot.draftSeq;
    if (epochChanged) {this.cancelDraftTimer();this.templateReference=null;}
    let drafts = draftsAccepted ? draftsFrom(next) : this.snapshot.drafts;
    let draftSeq = epochChanged ? next.appliedDraftSeq : Math.max(this.snapshot.draftSeq, next.appliedDraftSeq);
    // A native gesture/anchor may move a lamp while a slider command is in flight.
    // Keep the user's pending height/color, but move its emitter with the new base.
    if (!draftsAccepted && (next.source === 'gesture' || next.source === 'anchor')) {
      let rebased = false;
      drafts = drafts.map((draft) => {
        const before = current.lights.find((light) => light.lightId === draft.lightId)?.basePositionM;
        const after = next.lights.find((light) => light.lightId === draft.lightId)?.basePositionM;
        if (draft.space !== 'arWorld' || !before || !after || (before.x === after.x && before.y === after.y && before.z === after.z)) return draft;
        rebased = true;
        const position = draft.pose.positionM;
        return { ...draft, pose: { ...draft.pose, positionM: { x: position.x + after.x - before.x, y: position.y + after.y - before.y, z: position.z + after.z - before.z } } };
      });
      if (rebased) {
        ++draftSeq;
        this.cancelDraftTimer();
        this.draftTimer = setTimeout(() => { this.draftTimer = null; void this.flushDrafts().catch(() => undefined); }, 0);
      }
    }
    const placed = this.snapshot.placement && drafts.some(light => light.lightId === this.snapshot.placement?.lightId);
    const selectedLightId = placed ? this.snapshot.placement?.lightId :
      drafts.find(light => light.lightId === this.snapshot.selectedLightId)?.lightId ?? drafts[0]?.lightId;
    const selected = drafts.find(light => light.lightId === selectedLightId);
    const rgb = selected?.colorInputRGB ?? next.lights.find(light => light.lightId === selectedLightId)?.colorLinearRGB;
    this.patch({
      session: next, drafts, selectedLightId, draftSeq,
      ...(draftsAccepted && this.restorationExposure === null ? {ambientExposure: next.ambientExposure ?? this.snapshot.ambientExposure} : {}),
      ...(epochChanged ? {metrics: undefined} : {}),
      ...(placed ? {placement: undefined, error: null} : {}),
      ...(draftsAccepted && !this.colorInputDirty && rgb ? { colorHex: linearRGBToHex(rgb) } : {}),
      ...(next.lifecycle === 'failed' ? { phase: 'error' as const, busy: false, error: next.message ?? '原生场景运行失败。' } : {}),
    });
    if(this.restorationTargetSeq!==null && next.appliedDraftSeq>=this.restorationTargetSeq) {
      this.restorationTargetSeq=null;this.patch({restorationPending:false});
    }
    this.applyRestoredLightsIfReady();
  }
  private applyRestoredLightsIfReady(): void {
    const state=this.snapshot.session;
    if(!this.restorationLights || state?.lifecycle!=='running' || state.tracking!=='normal')return;
    const lights=this.restorationLights;this.restorationLights=null;
    const draftSeq=Math.max(this.snapshot.draftSeq,state.appliedDraftSeq)+1;
    this.restorationTargetSeq=draftSeq;
    const ambientExposure=this.restorationExposure??0.50;this.restorationExposure=null;
    this.patch({drafts:lights,draftSeq,ambientExposure,restorationPending:true});
    void this.flushDrafts().catch(()=>undefined);
  }
  private onNativeError(error: NativeError): boolean {
    const session = this.snapshot.session;
    // Model failures are displayed from versioned native modelMessage state.
    if (error.code === 'MODEL_FAILED') return false;
    if (error.sessionId && error.sessionId !== session?.sessionId) return false;
    if (error.sceneEpoch !== undefined && session && error.sceneEpoch < session.sceneEpoch) return false;
    this.patch({ error: error.message });
    return true;
  }
  readonly viewError = (error: NativeError): void => {
    if (this.onNativeError(error)) this.patch({ phase: 'error', busy: false });
  };
  readonly previewReady = (sessionId: string, _viewportRevision: number): void => {
    if (this.snapshot.session?.sessionId !== sessionId) return;
    this.viewReadySessionId = sessionId;
    // Read authoritative state rather than assuming that native preview/model/geometry is ready.
    const context = this.context();
    void this.engine.getState(context).then(async (state) => {
      if (!this.matches(context)) return;
      this.receive(state);
      await this.startIfReady();
    }).catch((error: unknown) => {
      if (this.matches(context)) this.patch({ phase: 'error', busy: false, error: errorMessage(error) });
    });
  };
  private async startIfReady(): Promise<void> {
    const state = this.snapshot.session;
    if (!state || !this.active || !this.snapshot.capabilities?.arSupported || !state.previewReady ||
      this.viewReadySessionId !== state.sessionId || this.startingSessionId === state.sessionId || state.lifecycle !== 'created') return;
    const generation = this.generation;
    const sceneGeneration = this.sceneGeneration;
    this.startingSessionId = state.sessionId;
    try {
      const started = await this.engine.startScene(this.context());
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      this.receive(started);
      this.patch({ phase: 'ready', busy: false, notice: this.snapshot.restoring ? '请对准参考图中的原场景，等待重定位后即可放灯。' : started.pipeline ? '点击位置在相机前方 1 米处放灯；单指拖动移动，双指捏合调整距离。' : '缓慢移动 iPhone 扫描场景，点击目标即可放置点光源。深度会自动准备。' });
      if (!this.active) await this.updateActivity();
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ phase: 'error', busy: false, error: errorMessage(error) });
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.startingSessionId = null;
    }
  }
  readonly setDepthModel = async (model: DepthModel): Promise<void> => {
    const session = this.snapshot.session;
    if(session?.pipeline){await this.setReconstruction({model});return;}
    if (!session || this.snapshot.busy || session.lifecycle === 'closed' || session.lifecycle === 'failed' ||
      !this.snapshot.capabilities?.models.includes(model)) return;
    const context = this.context(), generation = this.generation, sceneGeneration = this.sceneGeneration;
    const request = ++this.modelRequestSequence;
    this.patch({ error: null });
    try {
      const state = await this.engine.setDepthModel(context, model);
      if (generation === this.generation && sceneGeneration === this.sceneGeneration && this.matches(context)) this.receive(state);
    } catch (error) {
      if (request === this.modelRequestSequence && generation === this.generation &&
        sceneGeneration === this.sceneGeneration && this.matches(context)) this.patch({ error: errorMessage(error) });
    }
  };
  /** Resolve a supported pair before making one atomic native mutation. */
  readonly setReconstruction = async (changes: Partial<ReconstructionOptions>): Promise<void> => {
    const session=this.snapshot.session, method=this.engine.setReconstruction;
    if(!session?.pipeline || this.snapshot.busy || this.snapshot.reconstructionBusy || session.lifecycle==='closed')return;
    if(!method){this.patch({error:'请更新原生补光模块后切换计算管线。'});return;}
    if(session.depthModel.startsWith('depthart'))this.preferredDepthARTModel=session.depthModel;
    const pipeline=changes.pipeline??session.pipeline;
    const pairs=this.snapshot.capabilities?.reconstructCombinations?.filter(pair=>pair.pipeline===pipeline)??[];
    const supported=(model:DepthModel|undefined)=>model!==undefined&&pairs.some(pair=>pair.model===model);
    const model=changes.model??(supported(session.depthModel)?session.depthModel:supported(this.preferredDepthARTModel)?this.preferredDepthARTModel:pairs[0]?.model);
    if(!model || !supported(model)){this.patch({error:'该模型与所选管线不匹配。'});return;}
    const options:ReconstructionOptions={pipeline,model,timing:changes.timing??session.timing??'matched',showBulbs:changes.showBulbs??session.showBulbs??true};
    const context=this.context(),generation=this.generation,sceneGeneration=this.sceneGeneration;
    const request=++this.modelRequestSequence;
    this.patch({reconstructionBusy:true,error:null});
    try{
      const state=await method.call(this.engine,context,options);
      if(generation===this.generation&&sceneGeneration===this.sceneGeneration&&this.matches(context)){
        this.receive(state);
        if(state.depthModel.startsWith('depthart'))this.preferredDepthARTModel=state.depthModel;
      }
    }catch(error){
      if(request===this.modelRequestSequence&&generation===this.generation&&sceneGeneration===this.sceneGeneration&&this.matches(context))this.patch({error:errorMessage(error)});
    }finally{
      if(request===this.modelRequestSequence&&generation===this.generation&&sceneGeneration===this.sceneGeneration)this.patch({reconstructionBusy:false});
    }
  };
  readonly useDeviceDepth = async (): Promise<void> => { await this.depthCommand('useDeviceDepth'); };
  readonly resumeAutomaticCalibration = async (): Promise<void> => { await this.depthCommand('resumeAutomaticCalibration'); };
  private async depthCommand(name: 'useDeviceDepth' | 'resumeAutomaticCalibration'): Promise<void> {
    const method = this.engine[name];
    if (!this.snapshot.session || this.snapshot.session.pipeline || !method || this.snapshot.busy) return;
    const context = this.context(), generation = this.generation, sceneGeneration = this.sceneGeneration;
    const request = ++this.modelRequestSequence;
    try {
      const state = await method.call(this.engine, context);
      if (generation === this.generation && sceneGeneration === this.sceneGeneration && this.matches(context)) this.receive(state);
    } catch (error) {
      if (request === this.modelRequestSequence && generation === this.generation && sceneGeneration === this.sceneGeneration && this.matches(context)) this.patch({error: errorMessage(error)});
    }
  }
  readonly setAmbientExposure = (value: number): void => {
    if (!this.canEdit() || !Number.isFinite(value)) return;
    const ambientExposure = Math.round(Math.max(0, Math.min(1.20, value)) * 20) / 20;
    if (ambientExposure === this.snapshot.ambientExposure) return;
    this.cancelDraftTimer();
    this.patch({ambientExposure, draftSeq: this.snapshot.draftSeq + 1, error: null});
    this.previewAppearance({ambientExposure, showBulbs: this.snapshot.showBulbs});
  };
  readonly completeAmbientExposure = (value: number): void => {this.setAmbientExposure(value); void this.flushDrafts().catch(() => undefined);};
  readonly resetAmbientExposure = (): void => this.completeAmbientExposure(0.50);
  private previewAppearance(appearance: {ambientExposure?: number; showBulbs?: boolean}): Promise<void> {
    if (!this.snapshot.session || !this.engine.setSceneAppearance) return Promise.resolve();
    const version = ++this.appearanceVersion, generation = this.generation, sceneGeneration = this.sceneGeneration;
    const context = this.context();
    const work = (this.appearanceWork ?? Promise.resolve()).catch(() => {}).then(async () => {
      if (version !== this.appearanceVersion || generation !== this.generation || sceneGeneration !== this.sceneGeneration || !this.matches(context)) return;
      const next = await this.engine.setSceneAppearance!(context, appearance);
      if (generation === this.generation && sceneGeneration === this.sceneGeneration && this.matches(context)) this.receive(next);
    }).catch(error => {if (generation === this.generation && sceneGeneration === this.sceneGeneration && this.matches(context)) this.patch({error: errorMessage(error)});});
    this.appearanceWork = work;
    void work.then(() => {if (this.appearanceWork === work) this.appearanceWork = null;});
    return work;
  }
  readonly toggleBulbs = async (): Promise<void> => {
    if (!this.snapshot.session || this.snapshot.busy || !this.engine.setSceneAppearance) return;
    const showBulbs = !this.snapshot.showBulbs;
    this.patch({showBulbs});
    await this.previewAppearance({ambientExposure: this.snapshot.ambientExposure, showBulbs});
  };
  readonly setRenderMode = (renderMode: RenderMode): void => this.patch({ renderMode });
  readonly projectRenamed = (projectName: string): void => this.patch({projectName});
  readonly setPreviewMode = (mode: 'camera' | 'relight' | 'lightReference'): void => this.setRenderMode(mode);
  readonly setInteractionMode = (interactionMode: InteractionMode): void => {
    if(interactionMode==='calibrate'&&this.snapshot.session?.pipeline)return;
    this.patch({ interactionMode, placement: undefined });
  };

  readonly selectLight = (id: string): void => {
    const light = this.snapshot.drafts.find(item => item.lightId === id);
    if (!light) return;
    const rgb = light.colorInputRGB ?? this.snapshot.session?.lights.find(item => item.lightId === id)?.colorLinearRGB;
    this.colorInputDirty = false;
    this.patch({selectedLightId: id, placement: undefined, error: null, ...(rgb ? {colorHex: linearRGBToHex(rgb)} : {})});
  };
  readonly beginPlacement = (kind: LightKind): void => {
    if (!this.canEdit()) return;
    if (!this.hasFreeSlot()) return;
    const lightId = 'lamp-' + Date.now().toString(36) + '-' + (++this.requestSequence).toString(36);
    this.patch({placement: {lightId, kind}, interactionMode: 'light', error: null});
  };
  readonly cancelPlacement = (): void => this.patch({placement: undefined, interactionMode: 'none'});
  private canEdit(): boolean {
    return !this.snapshot.busy && !this.snapshot.restorationPending && this.snapshot.session?.lifecycle === 'running';
  }
  private hasFreeSlot(): boolean {
    if (this.snapshot.drafts.filter(light => light.enabled !== false).length < (this.technicalDemo ? this.snapshot.capabilities?.maxLights ?? 1 : Math.min(8, this.snapshot.capabilities?.maxLights ?? 8))) return true;
    this.patch({error: '已达到同时启用的灯数上限，请先关闭一盏。'});
    return false;
  }
  private queueDraft(drafts: LightDraft[]): void {
    this.patch({drafts, draftSeq: this.snapshot.draftSeq + 1, error: null});
    this.cancelDraftTimer();
    this.draftTimer = setTimeout(() => { this.draftTimer = null; void this.flushDrafts().catch(() => undefined); }, 40);
  }
  private editLight(edit: (light: LightDraft) => LightDraft): void {
    const id = this.snapshot.selectedLightId;
    if (!this.canEdit() || !id) return;
    this.queueDraft(this.snapshot.drafts.map(light => light.lightId === id ? edit(light) : light));
  }
  readonly toggleLight = (id: string): void => {
    const light = this.snapshot.drafts.find(item => item.lightId === id);
    if (!this.canEdit() || !light || (light.enabled === false && !this.hasFreeSlot())) return;
    this.queueDraft(this.snapshot.drafts.map(item => item.lightId === id ? {...item, enabled: item.enabled === false} : item));
    void this.flushDrafts().catch(() => undefined);
  };
  readonly deleteLight = (id: string): void => {
    const index = this.snapshot.drafts.findIndex(item => item.lightId === id);
    if (!this.canEdit() || index < 0) return;
    const drafts = this.snapshot.drafts.filter(item => item.lightId !== id);
    this.queueDraft(drafts);
    this.patch({templatePlacements:pruneTemplatePlacements(this.snapshot.templatePlacements,drafts.map(light=>light.lightId))});
    if (this.snapshot.selectedLightId === id) {
      const adjacent = drafts[Math.min(index, drafts.length - 1)];
      if (adjacent) this.selectLight(adjacent.lightId);
      else this.patch({selectedLightId: undefined, placement: undefined, interactionMode: 'none'});
    }
    void this.flushDrafts().catch(() => undefined);
  };
  readonly setTemperature = (kelvin: number): void => {
    const value = Math.round(Math.max(2700, Math.min(8000, kelvin)));
    this.editLight(({colorInputRGB, ...light}) => ({...light, colorMode: 'temperature', colorTemperatureK: value}));
  };
  readonly setShapeValue = (field: 'areaWidth' | 'areaHeight' | 'coneAngleDeg' | 'softness', value: number): void => {
    this.editLight(light => {
      if (light.kind === 'area' && field !== 'coneAngleDeg') return {...light, [field]: value};
      if (light.kind === 'spot' && (field === 'coneAngleDeg' || field === 'softness')) return {...light, [field]: value};
      return light;
    });
  };
  readonly setOrientation = (orientationQuat: Quaternion): void => {
    this.editLight(light => light.space === 'arWorld' ? {...light, aimTarget:undefined, pose: {...light.pose, orientationQuat}} : light);
  };
  readonly setHeight = (height: number): void => {
    if (!Number.isFinite(height)) return;
    const value = Math.max(0, Math.min(3, height));
    this.editLight((light) => {
      const base = this.snapshot.session?.lights.find((item) => item.lightId === light.lightId)?.basePositionM;
      return base && light.space === 'arWorld' ? { ...light, pose: { ...light.pose, positionM: { ...light.pose.positionM, y: base.y + value } } } : light;
    });
  };
  readonly setIntensity = (intensity: number): void => {
    if (Number.isFinite(intensity)) this.editLight((light) => ({ ...light, intensityScale: Math.max(0, Math.min(4, intensity)) }));
  };
  readonly setColorInput = (colorHex: string): void => { this.colorInputDirty = true; this.patch({ colorHex }); };
  readonly applyColor = (input = this.snapshot.colorHex): void => {
    const color = hexToLinearRGB(input);
    if (!color) { this.patch({ error: '请输入六位 RGB 十六进制颜色，例如 #FFAA80。' }); return; }
    this.colorInputDirty = false;
    this.patch({ colorHex: linearRGBToHex(color) });
    this.editLight(({colorTemperatureK, ...light}) => ({ ...light, colorMode: 'rgb', colorInputRGB: color }));
    void this.flushDrafts().catch(() => undefined);
  };
  readonly completeHeight = (value: number): void => { this.setHeight(value); void this.flushDrafts().catch(() => undefined); };
  readonly completeIntensity = (value: number): void => { this.setIntensity(value); void this.flushDrafts().catch(() => undefined); };

  private cancelDraftTimer(): void {
    if (this.draftTimer !== null) clearTimeout(this.draftTimer);
    this.draftTimer = null;
  }
  readonly flushDrafts = (): Promise<void> => {
    this.cancelDraftTimer();
    if (this.draining) return this.draining;
    const task = this.drainDrafts();
    this.draining = task;
    void task.then(() => { if (this.draining === task) this.draining = null; }, () => { if (this.draining === task) this.draining = null; });
    return task;
  };
  private async drainDrafts(): Promise<void> {
    const generation = this.generation;
    const sceneGeneration = this.sceneGeneration;
    try {
      if (this.appearanceWork) await this.appearanceWork;
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      while (this.snapshot.session && this.snapshot.draftSeq > this.snapshot.session.appliedDraftSeq) {
        if (this.appearanceWork) await this.appearanceWork;
        if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
        const context = this.context();
        const seq = this.snapshot.draftSeq;
        const lights = this.snapshot.drafts;
        this.patch({ applying: true });
        const result = await this.engine.applyDraft(context, seq, lights, ...(!this.technicalDemo ? [this.snapshot.ambientExposure] : []));
        if (generation !== this.generation || sceneGeneration !== this.sceneGeneration || !this.matches(context)) return;
        this.receive(result.state);
        if (result.state.appliedDraftSeq < seq) throw new Error('原生场景未接受最新灯光参数，请重试。');
      }
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) {
        this.patch({ error: errorMessage(error) });
        // getState is the only read allowed to recover a stale epoch.
        if (this.snapshot.session) {
          try { this.receive(await this.engine.getState(this.context())); } catch { /* Keep original operation error. */ }
        }
      }
      throw error;
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ applying: false });
    }
  }

  /** Settle native gestures before deciding whether leaving/restoring would discard edits. */
  readonly settleInteractions = async (): Promise<void> => {
    if (this.snapshot.busy) throw new Error('请等待当前操作完成。');
    const generation = this.generation, sceneGeneration = this.sceneGeneration;
    this.patch({placement:undefined, interactionMode:'none', busy:true, error:null});
    try {
      if (this.snapshot.session && this.engine.flushGestures) this.receive(await this.engine.flushGestures(this.context()));
      await this.flushDrafts();
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) throw new Error('编辑场景已变化，请重试。');
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({error:errorMessage(error)});
      throw error;
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({busy:false, interactionMode:'light'});
    }
  };

  readonly captureRelitPhoto = async (): Promise<{uri:string;effectApplied:boolean}> => {
    const capture=this.engine.captureRelitPhoto;
    if(!capture)throw new Error('此构建暂不支持实时拍照。');
    const context=this.context();
    await this.flushDrafts();
    if(!this.matches(context))throw new Error('相机场景已变化，请重新拍照。');
    return capture(context);
  };
  readonly getLiveCameraPose = async () => {
    if(!this.engine.getLiveCameraPose)throw new Error('此构建暂不支持实时方案。');
    await this.flushDrafts();
    return this.engine.getLiveCameraPose(this.context());
  };
  readonly switchCamera = async (front:boolean):Promise<void> => {
    if(!this.engine.switchCamera)throw new Error('请更新应用以使用摄像头翻转。');
    if(this.snapshot.busy||this.snapshot.restorationPending)throw new Error('请等待相机就绪。');
    await this.flushDrafts();
    const context=this.context();
    const sequence=Math.max(this.snapshot.draftSeq,this.snapshot.session?.appliedDraftSeq??0)+1;
    this.patch({busy:true,error:null,placement:undefined,interactionMode:'none'});
    try{
      const next=await this.engine.switchCamera(context,front,sequence);
      if(!this.matches(context))throw new Error('相机场景已变化，请重试。');
      this.receive(next);
      this.patch({drafts:[],draftSeq:sequence,templatePlacements:[],appliedPresetRevisionId:undefined,selectedLightId:undefined,placement:undefined,interactionMode:'light',renderMode:'relight',dirty:false,notice:front?'已切换到前置相机。':'已切换到后置相机。'});
    }catch(error){this.patch({error:errorMessage(error)});throw error;}
    finally{if(this.matches(context))this.patch({busy:false});}
  };
  readonly applyPortablePlan = async (lights:readonly LightDraft[],ambientExposure:number):Promise<void> => {
    if(!this.engine.applyPortablePlan)throw new Error('此构建暂不支持实时方案。');
    if(this.snapshot.busy||this.snapshot.restorationPending)throw new Error('请等待相机就绪。');
    const context=this.context();
    await this.flushDrafts();
    if(!this.matches(context))throw new Error('相机场景已变化，请重试。');
    const sequence=Math.max(this.snapshot.draftSeq,this.snapshot.session?.appliedDraftSeq??0)+1;
    const result=await this.engine.applyPortablePlan(context,sequence,lights,ambientExposure);
    if(!this.matches(context)||result.status!=='applied')throw new Error('方案没有应用到当前场景，请重试。');
    this.receive(result.state);
    this.patch({ambientExposure,templatePlacements:[],appliedPresetRevisionId:undefined,notice:'方案已套用，可继续调整灯位。'});
  };

  readonly startRelitVideo = async (): Promise<void> => {
    const start=this.engine.startRelitVideo;
    if(!start)throw new Error('此构建暂不支持实时录像。');
    const context=this.context();
    await this.flushDrafts();
    if(!this.matches(context))throw new Error('相机场景已变化，请重新录像。');
    await start(context);
  };

  readonly stopRelitVideo = async (): Promise<{uri:string}> => {
    const stop=this.engine.stopRelitVideo;
    if(!stop)throw new Error('此构建暂不支持实时录像。');
    return stop(this.context());
  };

  readonly save = (): Promise<string | null> => {
    if (this.saveWork) return this.saveWork;
    const work = this.performSave();
    this.saveWork = work;
    void work.finally(() => {if (this.saveWork === work) this.saveWork = null;});
    return work;
  };
  private async performSave(): Promise<string | null> {
    if (this.snapshot.busy || !this.snapshot.session) return null;
    const generation = this.generation;
    const sceneGeneration = this.sceneGeneration;
    this.patch({ busy: true, error: null, notice: null });
    try {
      // Commit the displayed drag/pinch before applying any queued slider changes.
      if (this.engine.flushGestures) this.receive(await this.engine.flushGestures(this.context()));
      await this.flushDrafts();
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return null;
      if (this.projectPort && this.snapshot.savedRevisionId && !this.snapshot.dirty && !this.snapshot.restorationPending) {
        this.patch({notice:'当前布光已保存。'});
        return this.snapshot.savedRevisionId;
      }
      const session = this.snapshot.session;
      if (this.snapshot.restorationPending || this.restorationLights) throw new Error('正在恢复原场景的灯位，请回到保存时的取景位置。');
      if (!session?.canSave) throw new Error('空间地图暂时无法保存。请对准有纹理的固定物体，缓慢横移手机，再试一次。');
      if (session.appliedDraftSeq !== this.snapshot.draftSeq) throw new Error('正在应用最新灯光参数，请稍后再试。');
      const draftSeq=this.snapshot.draftSeq;
      const capturedLighting = lightingFingerprint(this.snapshot.drafts, this.snapshot.ambientExposure);
      const capturedPresetRevisionId = this.snapshot.appliedPresetRevisionId;
      const snapshot = await this.engine.captureSnapshot(this.context(), draftSeq, session.stateRevision);
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return null;
      if(this.projectPort) {
        const revisionId=this.snapshot.appliedPresetRevisionId
          ?await this.projectPort.save(snapshot,draftSeq,session.stateRevision,this.snapshot.appliedPresetRevisionId,this.snapshot.templatePlacements)
          :await this.projectPort.save(snapshot,draftSeq,session.stateRevision,undefined,this.snapshot.templatePlacements);
        if(generation!==this.generation||sceneGeneration!==this.sceneGeneration)return null;
        this.savedPresetRevisionId = capturedPresetRevisionId;
        this.savedPlacements = JSON.stringify(this.snapshot.templatePlacements);
        this.savedLighting = capturedLighting;
        this.historicalRestore = false;
        this.patch({lastSnapshot:snapshot,savedRevisionId:revisionId,referenceImageUri:snapshot.referenceImageUri,notice:'项目已保存到本机。'});
        return revisionId;
      } else this.patch({ lastSnapshot: snapshot, notice: '已保存到本机演示存档。下次恢复时需要回到原场景。' });
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ error: errorMessage(error) });
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ busy: false });
    }
    return null;
  }

  /** Settle the current unsaved draft; template extraction never reads a stale project revision. */
  readonly captureTemplateDraft = async (): Promise<{lights:LightDraft[];ambientExposure:number}> => {
    await this.settleInteractions();
    return {lights:JSON.parse(JSON.stringify(this.snapshot.drafts)) as LightDraft[],ambientExposure:this.snapshot.ambientExposure};
  };
  readonly setTemplateCylinder = async (cylinder:CylinderReference|null):Promise<void> => {
    if(!this.engine.setTemplateCylinder)throw new Error('请更新原生开发版本以使用主体模板。');
    this.receive(await this.engine.setTemplateCylinder(this.context(),cylinder));
    this.patch({interactionMode:cylinder?'template':'light'});
  };
  readonly setTemplateTool = async (tool:'place'|'scale'|'aim'):Promise<void> => {
    if(!this.engine.setTemplateTool)throw new Error('请更新原生开发版本。');
    this.receive(await this.engine.setTemplateTool(this.context(),tool));
  };
  readonly flushTemplateCylinder = async ():Promise<CylinderReference|undefined> => {
    if(this.engine.flushGestures)this.receive(await this.engine.flushGestures(this.context()));
    return this.snapshot.session?.templateCylinder;
  };
  readonly initializeTemplateCylinder = async ():Promise<void> => {
    if(!this.engine.placeTemplateCylinder)throw new Error('请更新原生开发版本。');
    const session=this.snapshot.session;
    if(!session)throw new Error('场景尚未创建。');
    this.receive(await this.engine.placeTemplateCylinder(this.context(),{x:.5,y:.5},session.viewportRevision));
  };
  readonly faceTemplateCylinderCamera = async ():Promise<void> => {
    if(!this.engine.faceTemplateCylinderCamera)throw new Error('请更新原生开发版本。');
    this.receive(await this.engine.faceTemplateCylinderCamera(this.context()));
  };
  readonly previewTemplate = async (lights:LightDraft[],ambientExposure:number):Promise<void> => {
    if(!this.engine.setTemplatePreview)throw new Error('请更新原生开发版本。');
    this.receive(await this.engine.setTemplatePreview(this.context(),{lights,ambientExposure}));
  };
  readonly clearTemplatePreview = async ():Promise<void> => {
    if(!this.snapshot.session)return;
    if(this.engine.clearTemplatePreview)this.receive(await this.engine.clearTemplatePreview(this.context()));
    if(this.engine.setTemplateCylinder)this.receive(await this.engine.setTemplateCylinder(this.context(),null));
    this.patch({interactionMode:'light'});
  };
  readonly applyCylinderTemplate = async (lights:LightDraft[],ambientExposure:number,placement:TemplatePlacement,mode:'append'|'replace',replacing?:TemplatePlacement):Promise<void> => {
    if(this.snapshot.busy||this.snapshot.restorationPending)throw new Error('请等待当前场景恢复完成。');
    const generation=this.generation,sceneGeneration=this.sceneGeneration,context=this.context();
    const sequence=Math.max(this.snapshot.draftSeq,this.snapshot.session?.appliedDraftSeq??0)+1;
    this.patch({busy:true,error:null});
    try {
      const applied=await this.engine.applyDraft(context,sequence,lights,ambientExposure);
      if(generation!==this.generation||sceneGeneration!==this.sceneGeneration||!this.matches(context))throw new Error('编辑场景已变化，请重试。');
      if(applied.status!=='applied'||applied.state.appliedDraftSeq!==sequence)throw new Error('原生引擎未确认模板灯光，请重试。');
      this.receive(applied.state);
      const templatePlacements=mode==='append'?[...this.snapshot.templatePlacements.filter(item=>item!==replacing&&!item.lightIds.some(id=>placement.lightIds.includes(id))),placement]:[placement];
      this.patch({templatePlacements,appliedPresetRevisionId:placement.presetRevisionId,selectedLightId:placement.lightIds[0],interactionMode:'light',notice:'模板已应用，保存草稿可保留主体位置。'});
      await this.clearTemplatePreview().catch(()=>undefined);
    } catch(error) {if(this.matches(context))this.patch({error:errorMessage(error)});throw error;}
    finally {if(generation===this.generation&&sceneGeneration===this.sceneGeneration)this.patch({busy:false});}
  };
  readonly bringLightIntoView = async ():Promise<void> => {
    if(!this.snapshot.selectedLightId||!this.engine.bringLightIntoView)return;
    await this.settleInteractions();
    this.receive(await this.engine.bringLightIntoView(this.context(),this.snapshot.selectedLightId));
  };

  /** Supplied by the reference/geometry owner; never inferred from an arbitrary lamp position. */
  readonly setTemplateReference=(reference:SceneReferenceDTO|null):void=>{
    if(reference!==null){validateSceneReference(reference);if(!this.snapshot.session)throw new Error('场景尚未创建。');}
    this.templateReference=reference===null?null:JSON.parse(JSON.stringify(reference)) as SceneReferenceDTO;
  };
  private translationNotice<T>(result:TranslationResultDTO<T>):string{
    if(result.status==='missingReference')return '缺少模板应用所需参考：'+result.missing.map(k=>({subject:'主体位置',scale:'尺度',imageReference:'图片参考系',worldMap:'当前场景地图'})[k]).join('、');
    if(result.status==='unsupportedCapability')return '当前引擎不支持此模板：'+result.unsupported.join('、');
    return '';
  }
  readonly saveAsPreset=async(options?:SavePresetOptionsDTO):Promise<void>=>{
    if(this.snapshot.busy)return;
    if(!this.projectPort?.saveAsPreset){this.patch({error:'请在正式项目中保存个人模板。'});return;}
    const generation=this.generation,sceneGeneration=this.sceneGeneration;
    this.patch({busy:true,error:null,notice:null});
    try{
      const result=await this.projectPort.saveAsPreset(this.templateReference,options);
      if(generation!==this.generation||sceneGeneration!==this.sceneGeneration)return;
      if(result.status==='resolved')this.patch({notice:'已将上次保存的项目版本存为个人模板。'});
      else this.patch({error:this.translationNotice(result)});
    }catch(error){if(generation===this.generation&&sceneGeneration===this.sceneGeneration)this.patch({error:errorMessage(error)});}
    finally{if(generation===this.generation&&sceneGeneration===this.sceneGeneration)this.patch({busy:false});}
  };
  readonly applyPreset=async(presetRevisionId:string):Promise<void>=>{
    if(this.snapshot.busy||this.snapshot.restorationPending)return;
    const session=this.snapshot.session,capabilities=this.snapshot.capabilities;
    if(!session||session.lifecycle!=='running'||!capabilities||!this.projectPort?.preparePreset){this.patch({error:'请先打开可编辑的项目场景。'});return;}
    const generation=this.generation,sceneGeneration=this.sceneGeneration,context=this.context();
    this.patch({busy:true,error:null,notice:null});
    let commandStarted=false;
    let submittedSequence:number|undefined;
    const previousPreset=this.snapshot.appliedPresetRevisionId;
    try{
      await this.flushDrafts();
      if(generation!==this.generation||sceneGeneration!==this.sceneGeneration||!this.matches(context))return;
      const result=await this.projectPort.preparePreset(presetRevisionId,this.templateReference,{
        maxLights:capabilities.maxLights,supportedSpaces:capabilities.supportedSpaces,
        supportedColorModes:capabilities.supportedColorModes,orientationSupported:capabilities.orientationSupported});
      if(generation!==this.generation||sceneGeneration!==this.sceneGeneration||!this.matches(context))return;
      if(result.status!=='resolved'){this.patch({error:this.translationNotice(result)});return;}
      const sequence=Math.max(this.snapshot.draftSeq,this.snapshot.session?.appliedDraftSeq??0)+1;
      commandStarted=true;submittedSequence=sequence;
      const applied=await this.engine.applyDraft(context,sequence,[...result.value], ...(!this.technicalDemo ? [this.snapshot.ambientExposure] : []));
      if(generation!==this.generation||sceneGeneration!==this.sceneGeneration||!this.matches(context))return;
      if(applied.state.sessionId!==context.sessionId||applied.state.sceneEpoch!==context.sceneEpoch)throw new Error('原生模板确认不属于当前场景。');
      this.receive(applied.state);
      if(applied.status!=='applied'||applied.state.appliedDraftSeq!==sequence||this.snapshot.session?.appliedDraftSeq!==sequence)throw new Error('原生引擎未确认模板灯光，请重试。');
      this.patch({appliedPresetRevisionId:presetRevisionId,notice:'模板已应用到当前草稿。微调后点击保存，生成项目新版本。'});
    }catch(error){
      if(generation===this.generation&&sceneGeneration===this.sceneGeneration){
        if(commandStarted){
          let unchanged=false;
          try{
            const recovered=await this.engine.getState(this.context());
            if(generation!==this.generation||sceneGeneration!==this.sceneGeneration||!this.matches(context))return;
            unchanged=submittedSequence!==undefined&&recovered.appliedDraftSeq<submittedSequence;
            this.receive(recovered);
          }catch{}
          if(generation!==this.generation||sceneGeneration!==this.sceneGeneration)return;
          this.patch({appliedPresetRevisionId:unchanged?previousPreset:undefined});
        }
        this.patch({error:errorMessage(error)});
      }
    }finally{if(generation===this.generation&&sceneGeneration===this.sceneGeneration)this.patch({busy:false});}
  };

  readonly setAppActive = (active: boolean): void => {
    this.active = active;
    // Serialize background/foreground changes so a slow pause cannot beat a resume.
    this.activityWork = this.activityWork.then(() => this.updateActivity()).catch((error: unknown) => this.patch({ error: errorMessage(error) }));
  };
  private async updateActivity(): Promise<void> {
    const state = this.snapshot.session;
    if (!state || state.lifecycle === 'closed' || state.lifecycle === 'failed') return;
    const context = this.context();
    try {
      if (this.active && state.lifecycle === 'created') await this.startIfReady();
      else if (!this.active && state.lifecycle === 'running') this.receive(await this.engine.suspendScene(context));
      else if (this.active && state.lifecycle === 'suspended') this.receive(await this.engine.resumeScene(context));
    } catch (error) {
      if (this.matches(context)) throw error;
    }
  }
}
