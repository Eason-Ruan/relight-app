/** Node-only test adapter. Production app imports Expo adapters, never this module. */
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { writeFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join, resolve, sep } from 'node:path';
import { SqlDatabase } from './SqlDatabase';
import type { FileInfo, FileStore } from './FileStore';
import type { AssetLocatorDTO } from '../../features/assets/models/contracts';
import { BusinessError } from '../../core/models/errors';
export function nodeDatabase(path:string){
  const raw=new DatabaseSync(path);
  const db=new SqlDatabase({
    exec:async sql=>{raw.exec(sql);},
    run:async(sql,params=[])=>({changes:Number(raw.prepare(sql).run(...params).changes)}),
    get:async<T>(sql:string,params:readonly(string|number|null)[]=[])=>raw.prepare(sql).get(...params) as T??null,
    all:async<T>(sql:string,params:readonly(string|number|null)[]=[])=>raw.prepare(sql).all(...params) as T[],
  },async()=>raw.close());
  return {db,raw};
}
export class NodeFiles implements FileStore {
  constructor(readonly root:string){mkdirSync(root,{recursive:true});}
  path(locator:AssetLocatorDTO):string{
    const relative=locator.kind==='relativePath'?locator.relativePath:join('native',locator.mapId,locator.part);
    const result=resolve(this.root,relative);
    if(!result.startsWith(resolve(this.root)+sep))throw new BusinessError('INVALID_INPUT','Unsafe local path.');
    return result;
  }
  async inspect(locator:AssetLocatorDTO):Promise<FileInfo>{
    const file=this.path(locator),bytes=readFileSync(file);
    return {uri:pathToFileURL(file).href,byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  }
  async importFile(uri:string,id:string){
    const locator={kind:'relativePath' as const,relativePath:id+'.bin'},file=this.path(locator),pending=file+'.pending';
    if(existsSync(file))throw new Error('File already exists');
    try{copyFileSync(fileURLToPath(uri),pending);renameSync(pending,file);return {locator,info:await this.inspect(locator)};}
    catch(error){if(existsSync(pending))unlinkSync(pending);throw error;}
  }
  async readBytes(locator:AssetLocatorDTO){return new Uint8Array(readFileSync(this.path(locator)));}
  async writeDownloaded(bytes:Uint8Array,assetId:string){
    const locator={kind:'relativePath' as const,relativePath:assetId+'.bin'},path=this.path(locator),pending=path+'.pending';
    if(existsSync(path)){if(!Buffer.from(bytes).equals(readFileSync(path)))throw new Error('Immutable file differs');return {locator,info:await this.inspect(locator)};}
    try{writeFileSync(pending,bytes);renameSync(pending,path);return {locator,info:await this.inspect(locator)};}
    catch(error){if(existsSync(pending))unlinkSync(pending);throw error;}
  }
  async discard(locator:AssetLocatorDTO){const file=this.path(locator);if(existsSync(file))unlinkSync(file);}
}
export const nodeId=()=>randomUUID();
