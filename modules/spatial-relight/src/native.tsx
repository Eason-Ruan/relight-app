import React from 'react';
import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';
import { View, type ViewProps } from 'react-native';
import type { InteractionMode, LightKind, SceneMetrics, NativeError, RelightLook, RenderMode, SessionState, SpatialRelightAdapter, StateEvent } from './types';

type Subscription = { remove(): void };
type NativeModule = import('./depthart/reconstructContracts').ReconstructNative & import('./depthart/contracts').DepthARTNative & Omit<SpatialRelightAdapter, 'subscribeState' | 'subscribeError' | 'subscribeMetrics'> & {
  exportPhoto?(request: import('./types').PhotoExportRequest): Promise<import('./types').PhotoExportResult>;
  shareExport?(uri: string): Promise<{completed: boolean; activity: string; error: string}>;
  reconstructBenchmarkEnabled?(): boolean;
  beginReconstructBenchmark?(): Promise<SessionState>;
  depthARTValidationEnabled(): boolean;
  beginDepthARTValidation(): Promise<SessionState>;
  getArchiveFiles(mapId: string): Promise<import('./types').NativeArchiveFiles>;
  addListener(event: StateEvent, listener: (event: SessionState) => void): Subscription;
  addListener(event: 'onMetrics', listener: (event: SceneMetrics) => void): Subscription;
  addListener(event: 'onError', listener: (event: NativeError) => void): Subscription;
};
export interface SpatialRelightViewProps extends ViewProps {
  sessionId: string;
  relightLook?: RelightLook;
  renderMode: RenderMode | 'calibration';
  interactionMode: InteractionMode;
  activeLightId?: string;
  placementKind?: LightKind;
  onPreviewReady?: (event: { nativeEvent: { sessionId: string; viewportRevision: number } }) => void;
  onViewError?: (event: { nativeEvent: NativeError }) => void;
  onSelectLight?: (event: {nativeEvent: {lightId: string}}) => void;
  onAimComplete?: (event: {nativeEvent: {lightId: string}}) => void;
}

let native: NativeModule | null = null;
let loadError: unknown;
try { native = requireNativeModule<NativeModule>('SpatialRelight'); } catch (error) { loadError = error; }
let NativeView: React.ComponentType<SpatialRelightViewProps> | null = null;
if (native) {
  try { NativeView = requireNativeViewManager<SpatialRelightViewProps>('SpatialRelight'); } catch (error) { loadError = error; }
}

function moduleOrThrow(): NativeModule {
  if (!native || !NativeView) {
    throw Object.assign(new Error('原生补光模块未加载，请使用安装了 SpatialRelight 的 iOS 开发构建。'), { code: 'NATIVE_MODULE_UNAVAILABLE', cause: loadError });
  }
  return native;
}

type DepthARTRunner = import('./depthart/contracts').DepthARTRunner;
type DepthARTLoader = (native: import('./depthart/contracts').DepthARTNative & import('./depthart/reconstructContracts').ReconstructNative) => Promise<DepthARTRunner>;
let depthARTLoader: DepthARTLoader | undefined;
let depthARTRunner: Promise<DepthARTRunner> | undefined;
let depthARTStateSubscription: Subscription | undefined;

/** The technical app explicitly supplies its loader. The shared product adapter
 * has no runtime import of WebGPU, TypeGPU or their model/shader modules. */
export function registerDepthARTDemoRuntime(loader: DepthARTLoader): void {
  depthARTLoader = loader;
  if (native && !depthARTStateSubscription) depthARTStateSubscription=native.addListener('onStateChanged',observeDepthART);
  if (native?.reconstructBenchmarkEnabled?.() && native.beginReconstructBenchmark) {
    void native.beginReconstructBenchmark().then(observeDepthART).catch(error=>console.error('Reconstruction benchmark bootstrap failed',error));
  } else if (native?.depthARTValidationEnabled?.()) {
    void native.beginDepthARTValidation().then(observeDepthART).catch(error=>console.error('DepthART validation bootstrap failed',error));
  }
}
function requireDepthARTRuntime(): void {
  if (!depthARTLoader) throw new Error('DepthART 运行时仅在技术 Demo 中启用。');
}
function observeDepthART(state: SessionState): SessionState {
  if (!depthARTRunner && depthARTLoader && (state.pipeline === 'typegpu' || state.pipeline === 'typegpuMetal' || state.depthSource !== 'sceneDepth') && (state.depthModel === 'depthartSmall' || state.depthModel === 'depthartBase' || state.depthModel === 'depthartLarge')) {
    const module = moduleOrThrow();
    depthARTRunner = depthARTLoader(module);
  }
  if (depthARTRunner) void depthARTRunner.then(runner => runner.observe(state)).catch(async error => {
    const module = moduleOrThrow();
    const context = {sessionId: state.sessionId, sceneEpoch: state.sceneEpoch, requestId: 'depthart-bootstrap'};
    if (state.pipeline) {
      const work=await module.nextReconstructWork(context).catch(()=>null);
      if(work && work.kind!=='finished')await module.finishReconstructWork(context,work.id,{generation:work.generation,milliseconds:0,error:String(error),cpuReadbackBytes:0}).catch(()=>undefined);
    } else {
      const work = await module.takeDepthARTWork(context).catch(() => null);
      if (work) await module.completeDepthARTWork(context, work.id, new ArrayBuffer(0), 0, String(error)).catch(() => undefined);
    }
  });
  return state;
}

/** Production adapter only: there is no simulated camera or fallback renderer. */
export const spatialRelight: SpatialRelightAdapter = {
  getCapabilities: async () => {
    const capabilities = await moduleOrThrow().getCapabilities();
    const reconstructSupport={...capabilities.reconstructSupport,javascriptRuntimeRegistered:!!depthARTLoader};
    return depthARTLoader ? {...capabilities,reconstructSupport} : {...capabilities,
      reconstructSupport:{...(capabilities.productReconstructSupport ?? capabilities.reconstructSupport),javascriptRuntimeRegistered:false},
      models: capabilities.models.filter(model => model === 'daV2Small'),reconstructCombinations:(capabilities.productReconstructCombinations ?? capabilities.reconstructCombinations)?.filter(pair => pair.pipeline === 'coremlMetal' && pair.model === 'daV2Small') ?? [],computePolicy:'coremlMetal / cpuAndNeuralEngine'};
  },
  openScene: async (options) => {
    if (options.depthProfile === 'depthartDemo' || options.depthProfile === 'computeReconstruct' || options.depthModel?.startsWith('depthart')) requireDepthARTRuntime();
    const request = !depthARTLoader && !options.depthProfile ? {...options, depthProfile: 'productReconstruct' as const} : options;
    return observeDepthART(await moduleOrThrow().openScene(request));
  },
  startScene: async (ctx) => moduleOrThrow().startScene(ctx),
  getState: async (ctx) => moduleOrThrow().getState(ctx),
  setDepthModel: async (ctx, model) => {
    if (model.startsWith('depthart')) requireDepthARTRuntime();
    return observeDepthART(await moduleOrThrow().setDepthModel(ctx, model));
  },
  setReconstruction: async (ctx, options) => {
    requireDepthARTRuntime();
    const method=moduleOrThrow().setReconstruction;
    if(!method)throw new Error('请更新原生补光模块后切换计算管线。');
    return observeDepthART(await method(ctx,options));
  },
  useDeviceDepth: async (ctx) => {
    const method = moduleOrThrow().useDeviceDepth;
    if (!method) throw new Error('请更新原生补光模块后使用设备默认深度');
    return observeDepthART(await method(ctx));
  },
  resumeAutomaticCalibration: async (ctx) => {
    const method = moduleOrThrow().resumeAutomaticCalibration;
    if (!method) throw new Error('请更新原生补光模块后恢复自动选面');
    return method(ctx);
  },
  setSceneAppearance: async (ctx, appearance) => {
    const method = moduleOrThrow().setSceneAppearance;
    if (!method) throw new Error('请更新原生补光模块后调整环境曝光。');
    return method(ctx, appearance);
  },
  setTemplatePreview: async (ctx, preview) => moduleOrThrow().setTemplatePreview!(ctx, preview),
  clearTemplatePreview: async ctx => moduleOrThrow().clearTemplatePreview!(ctx),
  setTemplateTool: async (ctx, tool) => moduleOrThrow().setTemplateTool!(ctx, tool),
  setTemplateCylinder: async (ctx, cylinder) => moduleOrThrow().setTemplateCylinder!(ctx, cylinder),
  placeTemplateCylinder: async (ctx, point, revision) => moduleOrThrow().placeTemplateCylinder!(ctx, point, revision),
  faceTemplateCylinderCamera: async ctx => moduleOrThrow().faceTemplateCylinderCamera!(ctx),
  bringLightIntoView: async (ctx, id) => moduleOrThrow().bringLightIntoView!(ctx, id),
  applyDraft: async (ctx, seq, lights, ambientExposure) => moduleOrThrow().applyDraft(ctx, seq, lights, ambientExposure),
  flushGestures: async ctx => {
    const module = moduleOrThrow();
    return module.flushGestures ? module.flushGestures(ctx) : module.getState(ctx);
  },
  selectCalibration: async (ctx, point, revision) => moduleOrThrow().selectCalibration(ctx, point, revision),
  placeOrMoveLight: async (ctx, id, point, revision) => moduleOrThrow().placeOrMoveLight(ctx, id, point, revision),
  aimLight: async (ctx, id, point, revision) => {
    const method = moduleOrThrow().aimLight;
    if (!method) throw new Error('当前原生版本不支持灯光瞄准');
    return method(ctx, id, point, revision);
  },
  captureSnapshot: async (ctx, seq, revision) => moduleOrThrow().captureSnapshot(ctx, seq, revision),
  captureRelitPhoto: async ctx => {
    const method=moduleOrThrow().captureRelitPhoto;
    if(!method)throw new Error('请重新安装包含实时拍照功能的 iOS 构建。');
    return method(ctx);
  },
  getLiveCameraPose: async ctx => {
    const method=moduleOrThrow().getLiveCameraPose;
    if(!method)throw new Error('请重新安装包含实时方案功能的 iOS 构建。');
    return method(ctx);
  },
  switchCamera: async (ctx,front,seq) => {
    const method=moduleOrThrow().switchCamera;
    if(!method)throw new Error('请重新安装包含摄像头翻转功能的 iOS 构建。');
    return method(ctx,front,seq);
  },
  applyPortablePlan: async (ctx,seq,lights,ambientExposure) => {
    const method=moduleOrThrow().applyPortablePlan;
    if(!method)throw new Error('请重新安装包含实时方案功能的 iOS 构建。');
    return method(ctx,seq,lights,ambientExposure);
  },
  startRelitVideo: async ctx => {
    const method=moduleOrThrow().startRelitVideo;
    if(!method)throw new Error('请重新安装包含实时录像功能的 iOS 构建。');
    return method(ctx);
  },
  stopRelitVideo: async ctx => {
    const method=moduleOrThrow().stopRelitVideo;
    if(!method)throw new Error('请重新安装包含实时录像功能的 iOS 构建。');
    return method(ctx);
  },
  suspendScene: async (ctx) => moduleOrThrow().suspendScene(ctx),
  resumeScene: async (ctx) => moduleOrThrow().resumeScene(ctx),
  closeScene: async (id) => { await moduleOrThrow().closeScene(id); if (depthARTRunner) void depthARTRunner.then(runner => runner.close(id)).catch(() => undefined); },
  getLastDemoSnapshot: async () => moduleOrThrow().getLastDemoSnapshot(),
  subscribeState: (listener) => {
    const subscriptions = native ? (['onStateChanged', 'onLightChanged', 'onGeometryState'] as const).map((event) => native!.addListener(event, listener)) : [];
    return () => subscriptions.forEach((subscription) => subscription.remove());
  },
  subscribeMetrics: (listener) => {
    const subscription = native?.addListener('onMetrics', listener);
    return () => subscription?.remove();
  },
  subscribeError: (listener) => {
    const subscription = native?.addListener('onError', listener);
    return () => subscription?.remove();
  },
};

export function SpatialRelightView(props: SpatialRelightViewProps) {
  if (!NativeView) return <View style={props.style} />;
  return <NativeView {...props} />;
}

export async function readNativeArchiveFiles(mapId: string): Promise<import('./types').NativeArchiveFiles> {
  const module=moduleOrThrow();
  if(typeof module.getArchiveFiles!=='function')throw Object.assign(new Error('请重新构建包含归档文件接口的 iOS 开发版本。'),{code:'NATIVE_MODULE_UNAVAILABLE'});
  return module.getArchiveFiles(mapId);
}

export async function exportPhoto(request: import('./types').PhotoExportRequest): Promise<import('./types').PhotoExportResult> {
  const method = moduleOrThrow().exportPhoto;
  if (!method) throw new Error('请更新包含图片导出功能的 iOS 开发构建。');
  return method(request);
}

/** Presents system activities, including saving the file to Files. */
export async function shareExport(uri: string): Promise<{completed: boolean; activity: string; error: string}> {
  const method = moduleOrThrow().shareExport;
  if (!method) throw new Error('请更新包含系统分享功能的 iOS 开发构建。');
  return method(uri);
}
