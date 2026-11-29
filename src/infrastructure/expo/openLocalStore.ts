import type {LightTranslationService} from '../../features/translation/models/contracts';
import * as SQLite from 'expo-sqlite';
import { File, Directory, Paths } from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import { BusinessError } from '../../core/models/errors';
import { validateId, validatePreparedAsset } from '../../core/models/validation';
import type { AssetLocatorDTO } from '../../features/assets/models/contracts';
import { SqlDatabase } from '../storage/SqlDatabase';
import { LocalStore } from '../storage/LocalStore';
import type { FileInfo, FileStore } from '../storage/FileStore';
export interface NativeArchiveFiles { mapId: string; worldMap: FileInfo; preview?: FileInfo }
export type ArchiveReader = (mapId: string) => Promise<NativeArchiveFiles>;
/** App-owned immutable files. Native maps remain owned by the native archive service. */
export class ExpoFileStore implements FileStore {
  private root = new Directory(Paths.document, 'RelightAssets');
  constructor(private readonly archives: ArchiveReader) { this.root.create({ idempotent: true, intermediates: true }); }
  private relative(path: string): File {
    validatePreparedAsset({ metadata: { assetId:'path-check',workspaceId:'path-check',kind:'image',contentType:'image/jpeg',byteSize:0,sha256:'0'.repeat(64) },
      locator: { kind:'relativePath',relativePath:path } });
    return new File(this.root, path);
  }
  private async inspectFile(file: File): Promise<FileInfo> {
    if(!file.exists)throw new BusinessError('ASSET_UNAVAILABLE','File unavailable.');
    // Limit whole-buffer hashing on the JS side. Native map hashing streams on the native side.
    if(file.size>64*1024*1024)throw new BusinessError('INVALID_INPUT','Local media exceeds the current 64 MiB import limit.');
    const digest = await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256, await file.bytes());
    return { uri:file.uri,byteSize:file.size,sha256:Array.from(new Uint8Array(digest)).map(x=>x.toString(16).padStart(2,'0')).join('') };
  }
  async inspect(locator: AssetLocatorDTO): Promise<FileInfo> {
    if(locator.kind==='relativePath')return this.inspectFile(this.relative(locator.relativePath));
    const result=await this.archives(locator.mapId);
    const info=locator.part==='worldMap'?result.worldMap:result.preview;
    if(!info||result.mapId.toLowerCase()!==locator.mapId.toLowerCase())throw new BusinessError('ASSET_UNAVAILABLE','Native archive unavailable.');
    return info;
  }
  async importFile(uri: string,assetId: string) {
    validateId(assetId);
    if(!uri.startsWith('file://'))throw new BusinessError('INVALID_INPUT','Import requires a local picker file URI.');
    const temporary=this.relative(assetId+'.'+Crypto.randomUUID()+'.pending'), final=this.relative(assetId+'.bin');
    if(final.exists)throw new BusinessError('INVALID_INPUT','Asset ID is already in use.');
    try {
      if(temporary.exists)throw new BusinessError('INVALID_INPUT','Asset ID is already in use.');
      await new File(uri).copy(temporary);
      const info=await this.inspectFile(temporary);
      await temporary.move(final);
      return { locator: {kind:'relativePath' as const,relativePath:assetId+'.bin'},info:{...info,uri:final.uri} };
    } catch(error) {if(temporary.exists)temporary.delete();throw error;}
  }
  async readBytes(locator:AssetLocatorDTO){
    const info=await this.inspect(locator);if(info.byteSize>64*1024*1024)throw new BusinessError('INVALID_INPUT','当前云文件上限为 64 MiB。');
    return new File(info.uri).bytes();
  }
  async writeDownloaded(bytes:Uint8Array,assetId:string){
    validateId(assetId);if(bytes.byteLength>64*1024*1024)throw new BusinessError('INVALID_INPUT','当前云文件上限为 64 MiB。');
    const temporary=this.relative(assetId+'.'+Crypto.randomUUID()+'.pending'),final=this.relative(assetId+'.bin');
    if(final.exists){
      const previous=await this.inspectFile(final),hash=await Crypto.digest(Crypto.CryptoDigestAlgorithm.SHA256,new Uint8Array(bytes));
      const digest=Array.from(new Uint8Array(hash)).map(x=>x.toString(16).padStart(2,'0')).join('');
      if(previous.byteSize!==bytes.byteLength||previous.sha256!==digest)throw new BusinessError('ASSET_UNAVAILABLE','Immutable file differs.');
      return {locator:{kind:'relativePath' as const,relativePath:assetId+'.bin'},info:previous};
    }
    try{temporary.create({overwrite:false,intermediates:true});await temporary.write(bytes);const info=await this.inspectFile(temporary);
      await temporary.move(final);return {locator:{kind:'relativePath' as const,relativePath:assetId+'.bin'},info:{...info,uri:final.uri}};
    }catch(error){if(temporary.exists)temporary.delete();throw error;}
  }
  async discard(locator: AssetLocatorDTO): Promise<void> {
    if(locator.kind==='relativePath'){const file=this.relative(locator.relativePath);if(file.exists)file.delete();}
  }
}
/** Called once per app process; all repositories share this dedicated connection. */
export async function openExpoLocalStore(archives: ArchiveReader,translation?:LightTranslationService): Promise<LocalStore> {
  const raw=await SQLite.openDatabaseAsync('relight-projects.sqlite',{useNewConnection:true});
  const db=new SqlDatabase({
    exec:sql=>raw.execAsync(sql),
    run:async(sql,params=[])=>({changes:(await raw.runAsync(sql,[...params])).changes}),
    get:<T>(sql:string,params:readonly (string|number|null)[]=[])=>raw.getFirstAsync<T>(sql,[...params]),
    all:<T>(sql:string,params:readonly (string|number|null)[]=[])=>raw.getAllAsync<T>(sql,[...params]),
  },()=>raw.closeAsync());
  try{return await LocalStore.open({db,files:new ExpoFileStore(archives),id:()=>Crypto.randomUUID(),translation});}
  catch(error){await db.close();throw error;}
}
