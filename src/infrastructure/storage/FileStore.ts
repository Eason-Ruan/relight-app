import type { AssetDTO, AssetLocatorDTO } from '../../features/assets/models/contracts';
export interface FileInfo { uri: string; byteSize: number; sha256: string }
/** Immutable published files. File I/O happens outside SQL write transactions. */
export interface FileStore {
  inspect(locator: AssetLocatorDTO): Promise<FileInfo>;
  importFile(uri: string, assetId: string): Promise<{ locator: { kind: 'relativePath'; relativePath: string }; info: FileInfo }>;
  readBytes?(locator:AssetLocatorDTO):Promise<Uint8Array>;
  writeDownloaded?(bytes:Uint8Array,assetId:string):Promise<{locator:{kind:'relativePath';relativePath:string};info:FileInfo}>;
  discard(locator: AssetLocatorDTO): Promise<void>;
}
export function matchesFile(metadata: AssetDTO, info: FileInfo): boolean {
  return metadata.byteSize === info.byteSize && metadata.sha256 === info.sha256;
}
