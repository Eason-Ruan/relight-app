export interface AssetDTO { id: string; mimeType: string; byteLength: number; checksum: string; createdAt: string }
export interface AssetRepository {
  getMetadata(id: string): Promise<AssetDTO>;
  resolveLocalUri(id: string): Promise<string>;
  upload(localUri: string, mimeType: string): Promise<AssetDTO>;
  remove(id: string): Promise<void>;
}
