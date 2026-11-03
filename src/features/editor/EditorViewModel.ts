import type { CapturedSnapshot, Capabilities, InteractionMode, LightDraft, NativeError, RenderMode, SceneContext, SessionState, SpatialRelightAdapter } from '../../../modules/spatial-relight/src/types';
import { ObservableViewModel } from '../../shared/ObservableViewModel';
import { hexToLinearRGB, linearRGBToHex } from '../../shared/color';

export interface EditorSnapshot {
  phase: 'idle' | 'loading' | 'unsupported' | 'ready' | 'error';
  capabilities: Capabilities | null;
  session: SessionState | null;
  drafts: LightDraft[];
  draftSeq: number;
  renderMode: RenderMode;
  interactionMode: InteractionMode;
  busy: boolean;
  applying: boolean;
  error: string | null;
  notice: string | null;
  colorHex: string;
  lastSnapshot: CapturedSnapshot | null;
  restoring: boolean;
}
const initialSnapshot = (): EditorSnapshot => ({
  phase: 'idle', capabilities: null, session: null, drafts: [], draftSeq: 0,
  renderMode: 'relight', interactionMode: 'calibrate', busy: false, applying: false,
  error: null, notice: null, colorHex: '#FFE0B8', lastSnapshot: null, restoring: false,
});
function draftsFrom(state: SessionState): LightDraft[] {
  return state.lights.map(({ lightId, space, pose, colorMode, colorInputRGB, colorTemperatureK, intensityScale }) => ({
    lightId, space, pose: { positionM: { ...pose.positionM }, orientationQuat: [...pose.orientationQuat] },
    colorMode, colorInputRGB: colorInputRGB && [...colorInputRGB], colorTemperatureK, intensityScale,
  }));
}
function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && error && 'message' in error) return String(error.message);
  return '操作失败，请重试。';
}

/** A technical harness. Project persistence is deliberately outside this ViewModel. */
export class EditorViewModel extends ObservableViewModel<EditorSnapshot> {
  private generation = 0;
  private sceneGeneration = 0;
  private requestSequence = 0;
  private unsubscribe: (() => void)[] = [];
  private draftTimer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;
  private active = true;
  private colorInputDirty = false;
  private viewReadySessionId: string | null = null;
  private startingSessionId: string | null = null;
  private sceneCreationSettled: Promise<void> = Promise.resolve();
  private activityWork: Promise<void> = Promise.resolve();

  constructor(private readonly engine: SpatialRelightAdapter) { super(initialSnapshot()); }

  private patch(patch: Partial<EditorSnapshot>): void { this.publish({ ...this.snapshot, ...patch }); }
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
    void this.initialize(generation);
    return () => {
      if (generation !== this.generation) return;
      ++this.generation;
      ++this.sceneGeneration;
      this.unsubscribe.forEach((unsubscribe) => unsubscribe());
      this.unsubscribe = [];
      this.cancelDraftTimer();
      const session = this.snapshot.session;
      this.draining = null;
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
    this.patch({ session: null, drafts: [], draftSeq: 0, applying: false, busy: true, phase: 'loading', error: null, notice: null, restoring: !!mapId, interactionMode: 'calibrate' });
    try {
      // The native host runs one opener at a time. An abandoned open must close
      // its late result before a StrictMode remount can create another runtime.
      await previousCreation;
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      if (old) { await this.engine.closeScene(old.sessionId); oldClosed = true; }
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      // 'demo' identifies this harness only; it is not a persisted Project record.
      const opened = await this.engine.openScene({ projectId: 'demo', mode: 'ar', ...(mapId ? { mapId } : {}) });
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) {
        await this.engine.closeScene(opened.sessionId);
        return;
      }
      this.patch({ session: opened, drafts: draftsFrom(opened), draftSeq: opened.appliedDraftSeq });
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
    await this.createScene(this.generation);
  };
  readonly restoreLatest = async (): Promise<void> => {
    if (this.snapshot.busy || !this.snapshot.lastSnapshot || !this.snapshot.capabilities?.arSupported) return;
    await this.createScene(this.generation, this.snapshot.lastSnapshot.mapId);
  };

  /** Native events and promise responses share one ordering gate. */
  private receive(next: SessionState): void {
    const current = this.snapshot.session;
    if (!current || current.sessionId !== next.sessionId || next.sceneEpoch < current.sceneEpoch) return;
    if (next.sceneEpoch === current.sceneEpoch && (next.stateRevision < current.stateRevision || next.eventSeq < current.eventSeq)) return;
    const epochChanged = next.sceneEpoch > current.sceneEpoch;
    const draftsAccepted = epochChanged || next.appliedDraftSeq >= this.snapshot.draftSeq;
    if (epochChanged) this.cancelDraftTimer();
    let drafts = draftsAccepted ? draftsFrom(next) : this.snapshot.drafts;
    let draftSeq = epochChanged ? next.appliedDraftSeq : Math.max(this.snapshot.draftSeq, next.appliedDraftSeq);
    // A native gesture/anchor may move a lamp while a slider command is in flight.
    // Keep the user's pending height/color, but move its emitter with the new base.
    if (!draftsAccepted && (next.source === 'gesture' || next.source === 'anchor')) {
      let rebased = false;
      drafts = drafts.map((draft) => {
        const before = current.lights.find((light) => light.lightId === draft.lightId)?.basePositionM;
        const after = next.lights.find((light) => light.lightId === draft.lightId)?.basePositionM;
        if (!before || !after || (before.x === after.x && before.y === after.y && before.z === after.z)) return draft;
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
    this.patch({
      session: next, drafts,
      draftSeq,
      ...(draftsAccepted && !this.colorInputDirty && drafts[0]?.colorInputRGB ? { colorHex: linearRGBToHex(drafts[0].colorInputRGB) } : {}),
      ...(next.lifecycle === 'failed' ? { phase: 'error' as const, busy: false, error: next.message ?? '原生场景运行失败。' } : {}),
    });
  }
  private onNativeError(error: NativeError): boolean {
    const session = this.snapshot.session;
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
      this.patch({ phase: 'ready', busy: false, notice: this.snapshot.restoring ? '请对准参考图中的原场景，等待重定位后重新选择校准面。' : '移动 iPhone 扫描场景，点击平面校准，再切换到放灯。' });
      if (!this.active) await this.updateActivity();
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ phase: 'error', busy: false, error: errorMessage(error) });
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.startingSessionId = null;
    }
  }
  readonly setRenderMode = (renderMode: RenderMode): void => this.patch({ renderMode });
  readonly setInteractionMode = (interactionMode: InteractionMode): void => this.patch({ interactionMode });

  private editLight(edit: (light: LightDraft) => LightDraft): void {
    const state = this.snapshot.session;
    if (this.snapshot.busy || !state || state.lifecycle !== 'running' || !this.snapshot.drafts[0]) return;
    const drafts = this.snapshot.drafts.map(edit);
    this.patch({ drafts, draftSeq: this.snapshot.draftSeq + 1, error: null });
    this.cancelDraftTimer();
    this.draftTimer = setTimeout(() => { this.draftTimer = null; void this.flushDrafts().catch(() => undefined); }, 40);
  }
  readonly setHeight = (height: number): void => {
    if (!Number.isFinite(height)) return;
    const value = Math.max(0, Math.min(3, height));
    this.editLight((light) => {
      const base = this.snapshot.session?.lights.find((item) => item.lightId === light.lightId)?.basePositionM;
      return base ? { ...light, pose: { ...light.pose, positionM: { ...light.pose.positionM, y: base.y + value } } } : light;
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
    this.editLight((light) => ({ ...light, colorMode: 'rgb', colorInputRGB: color }));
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
      while (this.snapshot.session && this.snapshot.draftSeq > this.snapshot.session.appliedDraftSeq) {
        const context = this.context();
        const seq = this.snapshot.draftSeq;
        const lights = this.snapshot.drafts;
        this.patch({ applying: true });
        const result = await this.engine.applyDraft(context, seq, lights);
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

  readonly save = async (): Promise<void> => {
    if (this.snapshot.busy || !this.snapshot.session) return;
    const generation = this.generation;
    const sceneGeneration = this.sceneGeneration;
    this.patch({ busy: true, error: null, notice: null });
    try {
      await this.flushDrafts();
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      const session = this.snapshot.session;
      if (!session?.canSave || session.appliedDraftSeq !== this.snapshot.draftSeq) throw new Error('请等待空间追踪、几何和最新灯光参数就绪后保存。');
      const snapshot = await this.engine.captureSnapshot(this.context(), this.snapshot.draftSeq, session.stateRevision);
      if (generation !== this.generation || sceneGeneration !== this.sceneGeneration) return;
      this.patch({ lastSnapshot: snapshot, notice: '已保存到本机演示存档。下次恢复时需要回到原场景。' });
    } catch (error) {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ error: errorMessage(error) });
    } finally {
      if (generation === this.generation && sceneGeneration === this.sceneGeneration) this.patch({ busy: false });
    }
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
