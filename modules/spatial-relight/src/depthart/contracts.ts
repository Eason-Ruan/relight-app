import type {SceneContext, SessionState} from '../types';

export type DepthARTModel = 'depthartSmall' | 'depthartBase' | 'depthartLarge';
interface WorkBase { id: string; model: DepthARTModel }
export interface LoadWork extends WorkBase { kind: 'load'; generation: number }
export interface FrameWork extends WorkBase {
  kind: 'frame'; generation: number; pointer: string; frameId: number; epoch: number; timestamp: number;
  width: number; height: number; imageWidth: number; imageHeight: number;
  modelToImage: readonly number[]; contentRect: readonly number[];
}
export type DepthARTWork = LoadWork | FrameWork | (WorkBase & {kind: 'finished'});
export interface DepthARTNative {
  takeDepthARTWork(context: SceneContext): Promise<DepthARTWork | null>;
  readDepthARTBundle(context: SceneContext, model: DepthARTModel): Promise<ArrayBuffer>;
  completeDepthARTWork(context: SceneContext, id: string, bytes: ArrayBuffer, milliseconds: number, error: string | null): Promise<void>;
}
export interface DepthARTRunner {
  observe(state: SessionState): void;
  close(sessionId: string): void;
}
