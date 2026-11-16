import type {SceneContext} from '../types';
import type {DepthARTModel, FrameWork} from './contracts';

export type ReconstructPipeline = 'typegpu' | 'typegpuMetal';
export type ReconstructTiming = 'matched' | 'live';
/** Pointer/timeline values are decimal text: never round them through a JS number. */
export interface ReconstructFence {pointer: string; value: string}
export interface ReconstructLayer {pointer: string; width: number; height: number; format: 'bgra8unorm'}
export interface ReconstructOutputSurface {
  pointer: string; width: number; height: number; format: 'r32float'; slot: number;
  waitFence: ReconstructFence;
}
export interface ReconstructLight {
  kind: 0 | 1 | 2;
  position: readonly number[]; color: readonly number[]; intensity: number;
  direction: readonly number[]; right: readonly number[]; up: readonly number[];
  samples: readonly (readonly number[])[]; softness: number; coneAngleDeg: number;
}
export interface ReconstructRender {
  mode: number; showBulbs: boolean; aspectScale: readonly number[]; lights: readonly ReconstructLight[];
  exposure: number; relief: number; specular: number; shadow: number; occlusion: number;
}
interface ReconstructBase {
  id: string; model: DepthARTModel; generation: number;
  pipeline: ReconstructPipeline; timing: ReconstructTiming;
}
export interface ReconstructLoadWork extends ReconstructBase {
  kind: 'load'; preflightSurface?: ReconstructOutputSurface; timingDebug?:boolean;
  nativeCapabilities?: {r32FloatIOSurface: boolean; sharedEvent: boolean; slots: number; error: string | null; nativePresentationHandoff?: boolean};
}
/** Unconfigure Dawn's native canvas and drain before another owner acquires it. */
export interface ReconstructDetachWork extends ReconstructBase {
  kind: 'detach';
  /** Destroy model/weights/device for A/B→C and close. False preserves A↔B reuse. */
  releaseModel?: boolean;
}
export interface ReconstructFrameWork extends FrameWork, ReconstructBase {
  kind: 'frame'; op: 'infer' | 'draw';
  /** Experimental render probe, only with the explicit native benchmark flag. */
  timingDebug?:boolean;
  /** Inference always samples pointer. Presentation samples cameraPointer. */
  cameraPointer: string; cameraFrameId: number; cameraTimestamp: number;
  cameraImageWidth: number; cameraImageHeight: number;
  /** Column-major transforms from normalized display UV to normalized texture UV. */
  cameraDisplayToImage: readonly number[]; cameraDisplayToModel: readonly number[];
  layer: ReconstructLayer; render: ReconstructRender;
  outputSurface?: ReconstructOutputSurface;
}
export type ReconstructWork = ReconstructLoadWork | ReconstructDetachWork | ReconstructFrameWork | {kind: 'finished'};
export interface ReconstructReceipt {
  generation: number; frameId?: number; milliseconds: number; error: string | null;
  /** Every fence returned by endAccess, kept alive until native acknowledges. */
  producerFences?: readonly ReconstructFence[];
  /** Pure TypeGPU acknowledges only after its submitted work has completed. */
  presented?: boolean; gpuMilliseconds?: number; cpuReadbackBytes?: number;
  capabilities?: ReconstructCapabilities;
  /** CPU command encoding/submission only; never a GPU duration. */
  producerEncodeMilliseconds?: number;
  /** Set only after releaseModel work has really destroyed all model resources. */
  releasedModel?: boolean;
}
export interface ReconstructTimingMeasurement {
  generation: number; frameId: number; cameraFrameId?: number;
  measurement: 'timestamp-query' | 'shared-event-wall';
  /** GPU timestamps enclose only input preprocessing and the model compute pass. */
  inferenceGpuMilliseconds?: number;
  /** Only the camera/lighting render pass, excluding model and surface compute. */
  renderGpuMilliseconds?: number;
  renderTimestampStatus?: string;
  /** Benchmark-only, bounded samples of decimal uint64s; never camera pixels. */
  diagnostic?: {backend:string;slot:number;readbackArrivalWallMilliseconds?:number;inference?:{begin:string;end:string;status:string};render?:{begin:string;end:string;status:string}};
  /** CPU monotonic time from native work lease to all producer events completing. */
  producerCompletionLatencyMilliseconds?: number;
  /** Two uint64 timestamps only. Pixel readback remains zero bytes. */
  telemetryReadbackBytes: number;
}
export interface ReconstructCapabilities {
  shaderF16: boolean; iosurfaceImport: boolean; sharedEvent: boolean;
  r32RenderAttachment: boolean; nativeIOSurfacePool: boolean; timestampQuery: boolean;
  /** Entry-point availability; first presentation is acknowledged separately. */
  nativeWindowPresentation: boolean; nativePresentationHandoff: boolean;
  effectiveOptions: {
    inferenceInputSize: readonly [448,448]; modelOutput: 'f32-hwc4';
    sharedOutput: 'r32float' | null; sharedOutputUsage: 'render-attachment' | null;
    sharedStorageBinding: false; inferenceGpuTiming: 'timestamp-query' | 'unavailable';
    producerCompletionTiming: 'shared-event-wall' | 'queue-completion-wall';
    telemetryBytesPerSample: 0 | 16 | 32; pixelReadbackBytes: 0;
    renderGpuTiming: 'timestamp-query' | 'unavailable';
    presentationOwner: 'native-preroll-then-dawn' | 'native-metal';
    timestampBackend:'standard-typegpu/inference-only'|'separate-query-sets/raw-render-pass-v2';
    experimentalRenderProbe:boolean;
  };
}
export interface ReconstructNative {
  nextReconstructWork(context: SceneContext): Promise<ReconstructWork | null>;
  finishReconstructWork(context: SceneContext, id: string, receipt: ReconstructReceipt): Promise<void>;
  readDepthARTBundle(context: SceneContext, model: DepthARTModel): Promise<ArrayBuffer>;
  /** Asynchronous timing may arrive after the corresponding surface receipt. */
  reportReconstructTiming?(context: SceneContext, id: string, measurement: ReconstructTimingMeasurement): Promise<void>;
}
