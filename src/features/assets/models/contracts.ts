export interface AssetDTO {
  assetId: string;
  workspaceId: string;
  kind: 'image' | 'video' | 'worldMap' | 'mapPreview' | 'modelWeights';
  contentType: string;
  byteSize: number;
  sha256: string;
  widthPx?: number;
  heightPx?: number;
  durationMs?: number;
}
/** Local path is outside syncable Project/Preset documents. */
export interface LocalAssetDTO extends AssetDTO { localRelativePath: string }
export interface ModelWeightsDTO { modelId: string; modelVersion: string; format: string; weightsAssetId: string; sha256: string; inputSpecVersion: string; outputSpecVersion: string }
export interface AssetRepository {
  getMetadata(assetId: string): Promise<AssetDTO>;
  importToPersistentStorage(localUri: string, input: { workspaceId: string; kind: AssetDTO['kind']; contentType: string }): Promise<LocalAssetDTO>;
  resolveLocalUri(assetId: string): Promise<string>;
  upload(assetId: string): Promise<{ assetId: string; objectKey: string }>;
  remove(assetId: string): Promise<void>;
}
