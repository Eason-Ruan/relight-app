import type { BusinessId } from '../../../core/models/common';
export interface AssetDTO {
  assetId: BusinessId;
  workspaceId: BusinessId;
  kind: 'image' | 'video' | 'worldMap' | 'mapPreview' | 'modelWeights';
  contentType: string;
  byteSize: number;
  sha256: string;
  widthPx?: number;
  heightPx?: number;
  durationMs?: number;
}
/** Local-only; nativeArchive requires a real native resolver in Milestone II. */
export type AssetLocatorDTO =
  | { kind: 'relativePath'; relativePath: string }
  | { kind: 'nativeArchive'; mapId: BusinessId; part: 'worldMap' | 'reference' };
/** File preparation supplies actual metadata; registration is not a file-integrity check. */
export interface PreparedAssetDTO { metadata: AssetDTO; locator: AssetLocatorDTO }
export interface LocalAssetDTO extends AssetDTO { localRelativePath: string }
export interface ModelWeightsDTO {
  modelId: string; modelVersion: string; format: string; weightsAssetId: BusinessId;
  sha256: string; inputSpecVersion: string; outputSpecVersion: string;
}
export interface AssetRepository {
  /** Idempotent only for identical metadata and locator. */
  registerPrepared(input: PreparedAssetDTO): Promise<AssetDTO>;
  getMetadata(assetId: BusinessId): Promise<AssetDTO>;
  importToPersistentStorage(localUri: string, input: { workspaceId: BusinessId; kind: AssetDTO['kind']; contentType: string }): Promise<LocalAssetDTO>;
  resolveLocalUri(assetId: BusinessId): Promise<string>;
  upload(assetId: BusinessId): Promise<{ assetId: BusinessId; objectKey: string }>;
  remove(assetId: BusinessId): Promise<void>;
}
