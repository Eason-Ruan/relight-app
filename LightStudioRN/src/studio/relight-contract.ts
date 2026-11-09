// RN 与组员 Swift / Expo Module 的边界。当前文件只定义类型，不伪造原生实现。
export type SceneMode = 'image' | 'ar';
export type LightSpace = 'imageUV' | 'arWorld';

export type CommandContext = {
  sessionId: string;
  sceneEpoch: number;
  requestId: string;
};

export type LightDraft = {
  lightId: string;
  space: LightSpace;
  pose: {
    position: [number, number, number];
    orientationQuat: [number, number, number, number];
  };
  colorMode: 'temperature' | 'rgb';
  colorTemperatureK?: number;
  colorInputRGB?: [number, number, number];
  intensityScale: number;
};

export type LightSnapshot = LightDraft & {
  colorLinearRGB: [number, number, number];
  colorTransformVersion: string;
};

export type RelightCapabilities = {
  apiVersion: string;
  supportedModes: SceneMode[];
  maxLights: number;
  supportedLightParameters: string[];
};

export type OpenSceneResult = {
  sessionId: string;
  sceneEpoch: number;
  state: string;
};

export type ApplyDraftResult =
  | { status: 'applied'; appliedDraftSeq: number; stateRevision: number; lights: LightSnapshot[] }
  | { status: 'superseded'; appliedDraftSeq: number };

export interface SpatialRelightBridge {
  getCapabilities(): Promise<RelightCapabilities>;
  openScene(input: { projectId: string; mode: SceneMode; sourceAssetId?: string; mapId?: string }): Promise<OpenSceneResult>;
  startScene(context: CommandContext): Promise<void>;
  applyDraft(context: CommandContext, draftSeq: number, lights: LightDraft[]): Promise<ApplyDraftResult>;
  closeScene(context: CommandContext): Promise<void>;
}
