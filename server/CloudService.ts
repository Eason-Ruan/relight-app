import {validateLibrarySnapshot} from '../src/features/cloud/library';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createWriteStream,existsSync,renameSync,mkdirSync,unlinkSync,openSync,readSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import type {IncomingMessage} from 'node:http';
import type {AppleVerifier} from './AppleIdentity';
import {CloudDatabase} from './CloudDatabase';
import type {AssetDTO} from '../src/features/assets/models/contracts';
import type {CloudCredential,CloudIdentity,CloudMutation,CloudReceipt,CloudDocument,CloudRecord} from '../src/features/cloud/models/contracts';
import type {PresetRevisionDTO} from '../src/features/preset/models/contracts';
import {BusinessError} from '../src/core/models/errors';
import {validateId,validateAsset,validateName,validatePresetRevision,requireInput} from '../src/core/models/validation';
import {canonical,copy,object,validateCloudMutation} from '../src/features/cloud/validation';
export const digest=(s:string|Uint8Array)=>createHash('sha256').update(s).digest('hex');
interface AssetRow{metadata_json:string;object_key:string;ready:number}
interface ProjectRow{remote_version:string;document_json:string}
export class CloudService{
  readonly db:CloudDatabase;
  constructor(readonly options:{databasePath:string;objectsPath:string;verifyApple:AppleVerifier;appleEnabled?:boolean;now?:()=>number;maxAssetBytes?:number}){
    this.db=new CloudDatabase(options.databasePath);mkdirSync(options.objectsPath,{recursive:true});
  }
  private now(){return this.options.now?.()??Date.now();}
  configuration(){return {apiVersion:'1',auth:{apple:this.options.appleEnabled!==false},limits:{assetBytes:this.options.maxAssetBytes??64*1024*1024}};}
  private requireApple(){if(this.options.appleEnabled===false)throw new BusinessError('UNSUPPORTED_CAPABILITY','Apple 登录尚未配置，请先使用本机模式。');}
  challenge(){
    this.requireApple();
    this.db.raw.prepare('DELETE FROM challenges WHERE expires_at<?').run(this.now());
    this.db.raw.prepare('DELETE FROM sessions WHERE expires_at<?').run(this.now());
    const challengeId=randomUUID(),nonce=randomBytes(32).toString('hex');
    this.db.raw.prepare('INSERT INTO challenges(challenge_id,nonce,expires_at) VALUES(?,?,?)').run(challengeId,nonce,this.now()+300000);
    return {challengeId,nonce};
  }
  async signIn(input:unknown):Promise<CloudCredential>{
    this.requireApple();
    const p=object(input,['challengeId','identityToken'],'apple.login');validateId(p.challengeId);
    requireInput(typeof p.identityToken==='string','identityToken');
    const c=this.db.raw.prepare('SELECT * FROM challenges WHERE challenge_id=?').get(p.challengeId) as {nonce:string;expires_at:number;used:number}|undefined;
    if(!c||c.used||c.expires_at<this.now())throw new BusinessError('UNAUTHENTICATED','登录请求已过期，请重试。');
    const apple=await this.options.verifyApple(p.identityToken,c.nonce);
    return this.db.transaction(()=>{
      const consumed=this.db.raw.prepare('UPDATE challenges SET used=1 WHERE challenge_id=? AND used=0 AND expires_at>=?').run(p.challengeId as string,this.now());
      if(consumed.changes!==1)throw new BusinessError('UNAUTHENTICATED','登录请求已使用。');
      let user=this.db.raw.prepare('SELECT user_id FROM users WHERE apple_subject=?').get(apple.sub) as {user_id:string}|undefined;
      if(!user){user={user_id:randomUUID()};this.db.raw.prepare('INSERT INTO users VALUES(?,?,?)').run(user.user_id,apple.sub,new Date(this.now()).toISOString());}
      const token=randomBytes(32).toString('base64url'),expires=this.now()+30*86400000;
      this.db.raw.prepare('INSERT INTO sessions VALUES(?,?,?)').run(digest(token),user.user_id,expires);
      return {user:{userId:user.user_id},workspaceId:'account-'+user.user_id,token,expiresAt:new Date(expires).toISOString()};
    });
  }
  authenticate(header:string|undefined):CloudIdentity{
    if(!header?.startsWith('Bearer ')||header.length>512)throw new BusinessError('UNAUTHENTICATED','请先登录。');
    const r=this.db.raw.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').get(digest(header.slice(7)),this.now()) as {user_id:string}|undefined;
    if(!r)throw new BusinessError('UNAUTHENTICATED','登录已失效，请重新登录。');
    return {user:{userId:r.user_id},workspaceId:'account-'+r.user_id};
  }
  logout(header:string){this.db.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(header.slice(7)));}
  registerAsset(identity:CloudIdentity,input:unknown){
    validateAsset(input);requireInput(input.workspaceId===identity.workspaceId&&input.kind!=='modelWeights','asset.workspace');
    requireInput(input.byteSize<=(this.options.maxAssetBytes??64*1024*1024),'asset.maxBytes');
    return this.db.transaction(()=>{
      const previous=this.db.raw.prepare('SELECT * FROM assets WHERE user_id=? AND asset_id=?').get(identity.user.userId,input.assetId) as AssetRow|undefined;
      if(previous){
        requireInput(canonical(JSON.parse(previous.metadata_json))===canonical(input),'asset.immutable');
        const ready=!!previous.ready&&existsSync(join(this.options.objectsPath,previous.object_key));
        if(ready)this.inspectAsset(identity,input.assetId);
        return {assetId:input.assetId,objectKey:previous.object_key,ready};
      }
      const objectKey=randomUUID();
      this.db.raw.prepare('INSERT INTO assets(user_id,asset_id,metadata_json,object_key) VALUES(?,?,?,?)').run(identity.user.userId,input.assetId,canonical(input),objectKey);
      return {assetId:input.assetId,objectKey,ready:false};
    });
  }
  private asset(identity:CloudIdentity,id:string){
    validateId(id);const r=this.db.raw.prepare('SELECT * FROM assets WHERE user_id=? AND asset_id=?').get(identity.user.userId,id) as AssetRow|undefined;
    if(!r)throw new BusinessError('NOT_FOUND','Asset not found.');return {...r,metadata:JSON.parse(r.metadata_json) as AssetDTO};
  }
  async upload(identity:CloudIdentity,id:string,request:IncomingMessage){
    const a=this.asset(identity,id),temporary=join(this.options.objectsPath,randomUUID()+'.pending');
    const stream=createWriteStream(temporary,{flags:'wx',mode:0o600}),hash=createHash('sha256');let bytes=0;
    // Keep an error listener during iteration; stream errors must not escape as process exceptions.
    let streamError:Error|undefined;stream.on('error',e=>{streamError=e;});
    try{
      for await(const chunk of request){bytes+=chunk.length;
        if(bytes>a.metadata.byteSize||bytes>(this.options.maxAssetBytes??64*1024*1024))throw new BusinessError('INVALID_INPUT','Asset exceeds declared size.');
        hash.update(chunk);if(streamError)throw streamError;if(!stream.write(chunk))await once(stream,'drain');
      }
      stream.end();await once(stream,'close');if(streamError)throw streamError;
      requireInput(bytes===a.metadata.byteSize&&hash.digest('hex')===a.metadata.sha256,'asset.integrity');
      const destination=join(this.options.objectsPath,a.object_key);
      if(existsSync(destination)){const existing=this.inspectAsset(identity,id);requireInput(existing,'asset.integrity');unlinkSync(temporary);}
      else renameSync(temporary,destination);
      this.db.raw.prepare('UPDATE assets SET ready=1 WHERE user_id=? AND asset_id=?').run(identity.user.userId,id);
      return {assetId:id,objectKey:a.object_key};
    }finally{
      if(!stream.closed){stream.destroy();await once(stream,'close').catch(()=>undefined);}
      if(existsSync(temporary))unlinkSync(temporary);
    }
  }
  inspectAsset(identity:CloudIdentity,id:string){
    const a=this.asset(identity,id),path=join(this.options.objectsPath,a.object_key);
    if(!existsSync(path))throw new BusinessError('ASSET_UNAVAILABLE','Cloud file unavailable.');
    const file=openSync(path,'r'),buffer=Buffer.alloc(65536),hash=createHash('sha256');let size=0;
    try{for(;;){const n=readSync(file,buffer,0,buffer.length,null);if(!n)break;size+=n;hash.update(buffer.subarray(0,n));}}finally{closeSync(file);}
    if(size!==a.metadata.byteSize||hash.digest('hex')!==a.metadata.sha256)throw new BusinessError('ASSET_UNAVAILABLE','Cloud file integrity failure.');
    return {path,metadata:a.metadata};
  }
  mutate(identity:CloudIdentity,input:unknown):CloudReceipt{
    validateCloudMutation(input);const m=copy(input);requireInput(m.document.project.workspaceId===identity.workspaceId,'project.workspace');
    const fingerprint=digest(canonical(m)),user=identity.user.userId;
    return this.db.transaction(()=>{
      const old=this.db.raw.prepare('SELECT * FROM operations WHERE user_id=? AND op_id=?').get(user,m.opId) as {fingerprint:string;receipt_json:string}|undefined;
      if(old){requireInput(old.fingerprint===fingerprint,'opId.reusedWithDifferentBody');return JSON.parse(old.receipt_json) as CloudReceipt;}
      const p=this.db.raw.prepare('SELECT * FROM projects WHERE user_id=? AND project_id=?').get(user,m.projectId) as ProjectRow|undefined;
      let receipt:CloudReceipt;
      if((p?.remote_version??null)!==m.baseRemoteVersion){
        receipt={status:'conflict',opId:m.opId,projectId:m.projectId,targetRevisionId:m.targetRevisionId,remoteVersion:p?.remote_version??'absent'};
      }else{
        if(p)this.preserveHistory(JSON.parse(p.document_json) as CloudDocument,m.document);
        for(const asset of m.document.assets){
          const row=this.asset(identity,asset.assetId);
          requireInput(row.ready===1&&canonical(asset)===row.metadata_json,'asset.notUploaded');this.inspectAsset(identity,asset.assetId);
        }
        const version=randomUUID(),document=canonical(m.document);
        this.db.raw.prepare('INSERT INTO projects VALUES(?,?,?,?) ON CONFLICT(user_id,project_id) DO UPDATE SET remote_version=excluded.remote_version,document_json=excluded.document_json').run(user,m.projectId,version,document);
        this.db.raw.prepare('INSERT INTO project_versions VALUES(?,?,?,?)').run(user,m.projectId,version,document);
        receipt={status:'acknowledged',opId:m.opId,projectId:m.projectId,targetRevisionId:m.targetRevisionId,remoteVersion:version};
      }
      this.db.raw.prepare('INSERT INTO operations VALUES(?,?,?,?)').run(user,m.opId,fingerprint,JSON.stringify(receipt));return receipt;
    });
  }
  private preserveHistory(before:CloudDocument,after:CloudDocument){
    requireInput(before.project.createdAt===after.project.createdAt&&before.project.sourceAssetId===after.project.sourceAssetId,'project.immutable');
    for(const key of ['revisions','maps','presets','assets'] as const){
      const identifier={revisions:'revisionId',maps:'mapId',presets:'presetRevisionId',assets:'assetId'}[key];
      const next=new Map(after[key].map(v=>[(v as unknown as Record<string,string>)[identifier],canonical(v)]));
      for(const item of before[key])requireInput(next.get((item as unknown as Record<string,string>)[identifier])===canonical(item),'history.immutable');
    }
  }
  getProject(identity:CloudIdentity,id:string):CloudRecord{
    validateId(id);const p=this.db.raw.prepare('SELECT * FROM projects WHERE user_id=? AND project_id=?').get(identity.user.userId,id) as ProjectRow|undefined;
    if(!p)throw new BusinessError('NOT_FOUND','Cloud project not found.');return {remoteVersion:p.remote_version,document:JSON.parse(p.document_json)};
  }
  listProjects(identity:CloudIdentity,cursor?:string){
    if(cursor)validateId(cursor);
    const rows=this.db.raw.prepare('SELECT * FROM projects WHERE user_id=? AND project_id>? ORDER BY project_id LIMIT 51').all(identity.user.userId,cursor??'') as unknown as (ProjectRow&{project_id:string})[];
    return {projects:rows.slice(0,50).map(p=>({remoteVersion:p.remote_version,document:JSON.parse(p.document_json) as CloudDocument})),...(rows.length>50?{nextCursor:rows[49].project_id}:{})};
  }
  backupLibrary(identity:CloudIdentity,input:unknown){
    validateLibrarySnapshot(input);requireInput(input.workspaceId===identity.workspaceId,'library.workspace');
    const document=canonical(input);requireInput(Buffer.byteLength(document)<=1024*1024,'library.maxBytes');
    const fingerprint=digest(document);
    return this.db.transaction(()=>{
      const old=this.db.raw.prepare('SELECT backup_id,created_at FROM library_backups WHERE user_id=? AND fingerprint=?').get(identity.user.userId,fingerprint) as {backup_id:string;created_at:string}|undefined;
      if(old)return {backupId:old.backup_id,createdAt:old.created_at};
      const count=this.db.raw.prepare('SELECT count(*) n FROM library_backups WHERE user_id=?').get(identity.user.userId) as {n:number};
      if(count.n>=100)throw new BusinessError('RATE_LIMITED','Library backup quota reached.');
      const backupId=randomUUID(),createdAt=new Date(this.now()).toISOString();
      this.db.raw.prepare('INSERT INTO library_backups VALUES(?,?,?,?,?)').run(backupId,identity.user.userId,fingerprint,document,createdAt);
      return {backupId,createdAt};
    });
  }
  listLibrary(identity:CloudIdentity){
    return this.db.raw.prepare('SELECT backup_id,created_at FROM library_backups WHERE user_id=? ORDER BY created_at DESC,backup_id DESC LIMIT 100').all(identity.user.userId).map(r=>({backupId:String(r.backup_id),createdAt:String(r.created_at)}));
  }
  readLibrary(identity:CloudIdentity,id:string){
    validateId(id);const r=this.db.raw.prepare('SELECT document_json FROM library_backups WHERE user_id=? AND backup_id=?').get(identity.user.userId,id) as {document_json:string}|undefined;
    if(!r)throw new BusinessError('NOT_FOUND','Library backup not found.');
    return JSON.parse(r.document_json);
  }
  publish(identity:CloudIdentity,input:unknown){
    const p=object(input,['name','revision'],'publication');validateName(p.name);validatePresetRevision(p.revision);
    const revision=p.revision as PresetRevisionDTO,user=identity.user.userId;
    return this.db.transaction(()=>{
      const old=this.db.raw.prepare('SELECT publication_id,source_json FROM publications WHERE author_id=? AND source_revision_id=?').get(user,revision.presetRevisionId) as {publication_id:string;source_json:string}|undefined;
      if(old){requireInput(old.source_json===canonical(revision),'publication.immutable');return old.publication_id;}
      const id=randomUUID(),publicVersion={...copy(revision),presetId:randomUUID(),presetRevisionId:randomUUID(),createdAt:new Date(this.now()).toISOString()};
      this.db.raw.prepare('INSERT INTO publications VALUES(?,?,?,?,?,?,?)').run(id,user,revision.presetRevisionId,canonical(revision),canonical(publicVersion),p.name as string,publicVersion.createdAt);
      return id;
    });
  }
  browse(query:string,cursor?:string){
    requireInput(query.length<=120,'query');if(cursor)validateId(cursor);
    const rows=this.db.raw.prepare("SELECT * FROM publications WHERE instr(lower(name),lower(?))>0 AND publication_id>? ORDER BY publication_id LIMIT 51").all(query,cursor??'') as {publication_id:string;author_id:string;preset_json:string;name:string;published_at:string}[];
    return {presets:rows.slice(0,50).map(p=>{const v=JSON.parse(p.preset_json) as PresetRevisionDTO;return {publicationId:p.publication_id,authorId:p.author_id,presetId:v.presetId,presetRevisionId:v.presetRevisionId,name:p.name,publishedAt:p.published_at};}),...(rows.length>50?{nextCursor:rows[49].publication_id}:{})};
  }
  publicRevision(id:string){
    validateId(id);const rows=this.db.raw.prepare("SELECT preset_json FROM publications WHERE json_extract(preset_json,'$.presetRevisionId')=?").get(id) as {preset_json:string}|undefined;
    if(!rows)throw new BusinessError('NOT_FOUND','Community version not found.');return JSON.parse(rows.preset_json) as PresetRevisionDTO;
  }
}
