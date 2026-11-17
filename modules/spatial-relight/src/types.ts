export type DepthModel = 'daV2Small' | 'da3' | 'depthartSmall' | 'depthartBase' | 'depthartLarge';
export type ReconstructionPipeline = 'typegpu' | 'typegpuMetal' | 'coremlMetal';
export type ReconstructionTiming = 'matched' | 'live';
export interface ReconstructionCombination {pipeline: ReconstructionPipeline; model: DepthModel}
export interface ReconstructionOptions extends ReconstructionCombination {timing: ReconstructionTiming; showBulbs: boolean}
/** Transient preview appearance; never part of light drafts or persisted scenes. */
export type RelightLook = 'classic' | 'typegpu';
export type RenderMode = 'camera' | 'relight' | 'depth' | 'normals' | 'lightReference';
export type BulbDisplayMode = 'body' | 'outline' | 'hidden';
export type InteractionMode = 'calibrate' | 'light' | 'place' | 'aim' | 'template' | 'none';
export type LightKind = 'point' | 'area' | 'spot';
export type Vec3 = Readonly<{ x: number; y: number; z: number }>;
export type RGB = readonly [number, number, number];
export type Quaternion = readonly [number, number, number, number];
export type ViewportPoint = Readonly<{ x: number; y: number }>;
export type SceneContext = Readonly<{ sessionId: string; sceneEpoch: number; requestId: string }>;

export type LightPlacement =
  | { space: 'arWorld'; pose: { positionM: Vec3; orientationQuat: Quaternion } }
  | { space: 'imageUV'; pose: { u: number; v: number; zPreview: number; orientationQuat: Quaternion } };

export type LightShape =
  | { kind?: 'point'; areaWidth?: never; areaHeight?: never; softness?: never; coneAngleDeg?: never }
  | { kind: 'area'; areaWidth: number; areaHeight: number; softness: number; coneAngleDeg?: never }
  | { kind: 'spot'; coneAngleDeg: number; softness: number; areaWidth?: never; areaHeight?: never };

export type LightDraft = LightPlacement & LightShape & {
  lightId: string;
  enabled?: boolean;
  colorMode: 'rgb' | 'temperature';
  colorInputRGB?: RGB;
  colorTemperatureK?: number;
  intensityScale: number;
  /** AR world or photo x-right/y-up image short-side units, with signed zPreview. */
  aimTarget?: Vec3;
};
export type LightSnapshot = LightDraft & {
  colorLinearRGB: RGB;
  colorTransformVersion: string;
  basePositionM?: Vec3;
  heightM?: number;
};
export type TemplateTool = 'place' | 'scale' | 'aim';
export interface TemplateCylinder {
  space: 'arWorld' | 'imageUV';
  /** x right / y up / short-side units for photos; world metres for AR. */
  center: Vec3;
  diameter: number;
  height: number;
  /** Radians: zero faces +Z, positive turns toward +X. */
  yaw: number;
}
export interface TemplatePreview {lights: LightDraft[]; ambientExposure?: number}
export interface TemplateCylinderProjection {center: ViewportPoint; width: number; height: number; yaw: number}
export interface SceneMetrics {
  sessionId: string;
  sceneEpoch: number;
  eventSeq: number;
  stateRevision: number;
  appliedDraftSeq: number;
  fps: number;
  gpuMilliseconds?: number;
  presentationFPS?: number;
  inferenceFPS?: number;
  inferenceGpuMilliseconds?: number;
  producerCompletionLatencyMilliseconds?: number;
  telemetryReadbackBytes?: number;
  inferenceMilliseconds?: number;
  depthAgeMilliseconds?: number;
  depthFreshness?: number;
  coverage: number;
  p95FrameMilliseconds?: number;
  thermalState?: string;
  inferenceBackend?: string;
  successfulPredictionCount?: number;
  firstDepthReadyMilliseconds?: number;
  lastRegionSwitchMilliseconds?: number;
}
export interface SessionState {
  mode?: 'ar' | 'image';
  cameraFacing?: 'front' | 'back';
  sourceAssetId?: string;
  imageWidth?: number;
  imageHeight?: number;
  sessionId: string;
  sceneEpoch: number;
  eventSeq: number;
  stateRevision: number;
  appliedDraftSeq: number;
  lifecycle: 'created' | 'running' | 'suspended' | 'closed' | 'failed';
  previewReady: boolean;
  viewportRevision: number;
  depthModel: DepthModel;
  pipeline?: ReconstructionPipeline;
  timing?: ReconstructionTiming;
  showBulbs?: boolean;
  bulbDisplayMode?: BulbDisplayMode;
  ambientExposure?: number;
  depthSource?: 'sceneDepth' | DepthModel;
  depthSelection?: 'deviceDefault' | 'forcedModel';
  depthStatus?: 'preparing' | 'available' | 'waiting';
  supportsSceneDepth?: boolean;
  calibrationMode?: 'automatic' | 'manualLocked';
  calibrationRegionId?: string;
  candidateCount?: number;
  inferenceBackend?: string;
  successfulPredictionCount?: number;
  firstDepthReadyMilliseconds?: number;
  lastRegionSwitchMilliseconds?: number;
  inferenceMilliseconds?: number;
  modelState: 'loading' | 'ready' | 'failed';
  tracking: 'initializing' | 'normal' | 'limited' | 'relocalizing' | 'unavailable' | 'notApplicable';
  mapping: 'notAvailable' | 'limited' | 'extending' | 'mapped' | 'notApplicable';
  calibrationSelected: boolean;
  geometryStatus: 'waitingCalibration' | 'valid' | 'stale' | 'failed';
  lights: LightSnapshot[];
  templateTool?: TemplateTool;
  templateCylinder?: TemplateCylinder;
  templateCylinderProjection?: TemplateCylinderProjection;
  templateCameraYaw?: number;
  templatePreviewActive?: boolean;
  canSave: boolean;
  message?: string;
  modelMessage?: string;
  geometryMessage?: string;
  source?: string;
  requestId?: string;
}
export interface Capabilities {
  apiVersion?: number;
  supportedModes?: ('ar' | 'image')[];
  supportedLightKinds?: LightKind[];
  parameterRanges?: Readonly<Record<'intensityScale' | 'areaSizeM' | 'areaSizeImage' | 'softness' | 'coneAngleDeg' | 'heightM', readonly [number, number]>>;
  temperatureRangeK?: readonly [number, number];
  arSupported: boolean;
  supportsSceneDepth?: boolean;
  supportsFrontCamera?: boolean;
  imageSupported: boolean;
  maxLights: number;
  supportedSpaces: LightDraft['space'][];
  supportedColorModes: LightDraft['colorMode'][];
  orientationSupported: boolean;
  models: DepthModel[];
  reconstructCombinations?: readonly ReconstructionCombination[];
  /** Cached resource/native prediction; real Dawn/Core ML preflight runs on selection. */
  reconstructSupport?: Readonly<Record<string,unknown>>;
  /** Native product availability also covers photos on devices without AR. */
  productReconstructCombinations?: readonly ReconstructionCombination[];
  productReconstructSupport?: Readonly<Record<string,unknown>>;
  renderModes: RenderMode[];
  computePolicy: string;
}
export interface OpenSceneRequest {
  projectId: string;
  mode: 'ar' | 'image';
  sourceAssetId?: string;
  sourceUri?: string;
  mapId?: string;
  /** Omitted: AR uses raw sceneDepth when supported, otherwise DA V2. Images retain DA V2. */
  depthModel?: DepthModel;
  /** Explicit product reconstruction runs native V2; the other profiles belong to the technical demo. */
  depthProfile?: 'depthartDemo' | 'computeReconstruct' | 'productReconstruct';
}
export interface SceneAppearance {ambientExposure?: number; showBulbs?: boolean; bulbDisplayMode?: BulbDisplayMode}
export interface CapturedSnapshot {
  /** Older native archives default to 0.5. */
  ambientExposure?: number;
  schemaVersion: 1 | 2;
  sourceAssetId?: string;
  mapId?: string;
  lights: LightSnapshot[];
  appliedDraftSeq: number;
  stateRevision: number;
  createdAt: string;
  referenceImageUri?: string;
  mapAssetRefs?: { worldMapAssetId: string; mapPreviewAssetId?: string };
}
export interface NativeError {
  code: string;
  message: string;
  recoverable: boolean;
  sessionId?: string;
  sceneEpoch?: number;
  requestId?: string;
}
export type StateEvent = 'onStateChanged' | 'onLightChanged' | 'onGeometryState';
export interface SpatialRelightAdapter {
  getCapabilities(): Promise<Capabilities>;
  openScene(options: OpenSceneRequest): Promise<SessionState>;
  startScene(context: SceneContext): Promise<SessionState>;
  getState(context: SceneContext): Promise<SessionState>;
  setDepthModel(context: SceneContext, model: DepthModel): Promise<SessionState>;
  setReconstruction?(context: SceneContext, options: ReconstructionOptions): Promise<SessionState>;
  setSceneAppearance?(context: SceneContext, appearance: SceneAppearance): Promise<SessionState>;
  setTemplatePreview?(context: SceneContext, preview: TemplatePreview): Promise<SessionState>;
  clearTemplatePreview?(context: SceneContext): Promise<SessionState>;
  setTemplateTool?(context: SceneContext, tool: TemplateTool): Promise<SessionState>;
  setTemplateCylinder?(context: SceneContext, cylinder: (TemplateCylinder & {restoreOrientation?: boolean}) | null): Promise<SessionState>;
  placeTemplateCylinder?(context: SceneContext, point: ViewportPoint, viewportRevision: number): Promise<SessionState>;
  faceTemplateCylinderCamera?(context: SceneContext): Promise<SessionState>;
  bringLightIntoView?(context: SceneContext, lightId: string): Promise<SessionState>;
  /** Commit the currently displayed native gesture before flushing/capturing a draft. */
  flushGestures?(context: SceneContext): Promise<SessionState>;
  applyDraft(context: SceneContext, draftSeq: number, lights: LightDraft[], ambientExposure?: number): Promise<{ status: 'applied' | 'superseded'; state: SessionState }>;
  useDeviceDepth?(context: SceneContext): Promise<SessionState>;
  resumeAutomaticCalibration?(context: SceneContext): Promise<SessionState>;
  selectCalibration(context: SceneContext, point: ViewportPoint, viewportRevision: number): Promise<SessionState>;
  placeOrMoveLight(context: SceneContext, lightId: string, point: ViewportPoint, viewportRevision: number): Promise<SessionState>;
  aimLight?(context: SceneContext, lightId: string, point: ViewportPoint, viewportRevision: number): Promise<SessionState>;
  captureSnapshot(context: SceneContext, expectedDraftSeq: number, expectedStateRevision: number): Promise<CapturedSnapshot>;
  captureRelitPhoto?(context: SceneContext): Promise<{uri:string;effectApplied:boolean}>;
  getLiveCameraPose?(context:SceneContext):Promise<{positionM:Vec3;orientationQuat:Quaternion}>;
  switchCamera?(context:SceneContext,front:boolean,draftSeq:number):Promise<SessionState>;
  applyPortablePlan?(context:SceneContext,draftSeq:number,lights:readonly LightDraft[],ambientExposure:number):Promise<{status:'applied'|'superseded';state:SessionState}>;
  startRelitVideo?(context: SceneContext): Promise<{recording:boolean}>;
  stopRelitVideo?(context: SceneContext): Promise<{uri:string}>;
  suspendScene(context: SceneContext): Promise<SessionState>;
  resumeScene(context: SceneContext): Promise<SessionState>;
  closeScene(sessionId: string): Promise<void>;
  getLastDemoSnapshot(): Promise<CapturedSnapshot | null>;
  subscribeState(listener: (state: SessionState) => void): () => void;
  subscribeMetrics?(listener: (metrics: SceneMetrics) => void): () => void;
  subscribeError(listener: (error: NativeError) => void): () => void;
}

/** Local-only archive descriptors. Never include these URIs in syncable business payloads. */
export interface NativeArchiveFiles {
  mapId: string;
  worldMap: {uri:string;byteSize:number;sha256:string};
  preview?: {uri:string;byteSize:number;sha256:string};
}

/** Immutable saved-photo export input. URIs are local-only and never synced. */
export interface PhotoExportRequest {
  sourceAssetId: string;
  sourceUri: string;
  revisionId: string;
  snapshot: { lights: readonly LightDraft[]; ambientExposure: number };
  format: 'JPG' | 'PNG';
  quality: 'original' | 'small';
}
export interface PhotoExportResult {
  uri: string;
  width: number;
  height: number;
  format: 'JPG' | 'PNG';
  revisionId: string;
  sourceAssetId: string;
}
