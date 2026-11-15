import React from 'react';
import { requireNativeModule, requireNativeViewManager } from 'expo-modules-core';
import { View, type ViewProps } from 'react-native';
import type { InteractionMode, LightKind, SceneMetrics, NativeError, RelightLook, RenderMode, SessionState, SpatialRelightAdapter, StateEvent } from './types';

type Subscription = { remove(): void };
type NativeModule = Omit<SpatialRelightAdapter, 'subscribeState' | 'subscribeError' | 'subscribeMetrics'> & {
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

/** Production adapter only: there is no simulated camera or fallback renderer. */
export const spatialRelight: SpatialRelightAdapter = {
  getCapabilities: async () => moduleOrThrow().getCapabilities(),
  openScene: async (options) => moduleOrThrow().openScene(options),
  startScene: async (ctx) => moduleOrThrow().startScene(ctx),
  getState: async (ctx) => moduleOrThrow().getState(ctx),
  setDepthModel: async (ctx, model) => moduleOrThrow().setDepthModel(ctx, model),
  useDeviceDepth: async (ctx) => {
    const method = moduleOrThrow().useDeviceDepth;
    if (!method) throw new Error('请更新原生补光模块后使用设备默认深度');
    return method(ctx);
  },
  resumeAutomaticCalibration: async (ctx) => {
    const method = moduleOrThrow().resumeAutomaticCalibration;
    if (!method) throw new Error('请更新原生补光模块后恢复自动选面');
    return method(ctx);
  },
  applyDraft: async (ctx, seq, lights) => moduleOrThrow().applyDraft(ctx, seq, lights),
  selectCalibration: async (ctx, point, revision) => moduleOrThrow().selectCalibration(ctx, point, revision),
  placeOrMoveLight: async (ctx, id, point, revision) => moduleOrThrow().placeOrMoveLight(ctx, id, point, revision),
  aimLight: async (ctx, id, point, revision) => {
    const method = moduleOrThrow().aimLight;
    if (!method) throw new Error('当前原生版本不支持灯光瞄准');
    return method(ctx, id, point, revision);
  },
  captureSnapshot: async (ctx, seq, revision) => moduleOrThrow().captureSnapshot(ctx, seq, revision),
  suspendScene: async (ctx) => moduleOrThrow().suspendScene(ctx),
  resumeScene: async (ctx) => moduleOrThrow().resumeScene(ctx),
  closeScene: async (id) => moduleOrThrow().closeScene(id),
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
