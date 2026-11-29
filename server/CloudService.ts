import {validateLibrarySnapshot,type LibrarySnapshot} from '../src/features/cloud/library';
import {createHash,randomBytes,randomUUID} from 'node:crypto';
import {createWriteStream,existsSync,renameSync,mkdirSync,unlinkSync,openSync,readSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {once} from 'node:events';
import type {IncomingMessage} from 'node:http';
import type {AppleVerifier} from './AppleIdentity';
import {CloudDatabase} from './CloudDatabase';
import {EmailAuth} from './EmailAuth';
import {createSession} from './Sessions';
import type {AssetDTO} from '../src/features/assets/models/contracts';
import type {CloudCredential,CloudIdentity,CloudMutation,CloudReceipt,CloudDocument,CloudRecord} from '../src/features/cloud/models/contracts';
import type {PresetRevisionDTO} from '../src/features/preset/models/contracts';
import {BusinessError} from '../src/core/models/errors';
import {validateId,validateAsset,validateName,validatePresetRevision,requireInput} from '../src/core/models/validation';
import {canonical,copy,object,validateCloudMutation} from '../src/features/cloud/validation';
export const digest=(s:string|Uint8Array)=>createHash('sha256').update(s).digest('hex');
interface AssetRow{metadata_json:string;object_key:string;ready:number}
interface ProjectRow{remote_version:string;document_json:string}

const isLegacyPreset=(preset:PresetRevisionDTO)=>preset.schemaVersion<3 && preset.cylinderTemplate===undefined;
const isInFrame=(u:number,v:number)=>u>=0 && u<=1 && v>=0 && v<=1;
const isLegacyGroup=(group:LibrarySnapshot['photoGroups'][number])=>
  group.lights.every(light=>light.aimTarget===undefined && isInFrame(light.u,light.v));
const isLegacyLibraryPreset=(preset:LibrarySnapshot['presets'][number])=>preset.revisions.every(isLegacyPreset);

function legacyProject(doc:CloudDocument):CloudDocument|undefined{
  if(doc.presets.some(preset=>!isLegacyPreset(preset)) ||
    doc.revisions.some(revision=>revision.templatePlacements?.length || revision.lights.some(light=>
      light.aimTarget!==undefined || (light.space==='imageUV' && !isInFrame(light.pose.u,light.pose.v)))))return undefined;
  return {...doc,revisions:doc.revisions.map(({templatePlacements:_,...revision})=>revision)};
}

export class CloudService{
  readonly db:CloudDatabase;
  readonly email?:EmailAuth;
  constructor(readonly options:{databasePath:string;objectsPath:string;verifyApple:AppleVerifier;appleEnabled?:boolean;email?:{secret:string;sendCode:(email:string,code:string,purpose:'register'|'login'|'reset'|'delete'|'change')=>Promise<void>};now?:()=>number;maxAssetBytes?:number}){
    this.db=new CloudDatabase(options.databasePath);mkdirSync(options.objectsPath,{recursive:true});
    if(options.email)this.email=new EmailAuth(this.db,options.email.secret,options.email.sendCode,()=>this.now());
  }
  private now(){return this.options.now?.()??Date.now();}
  configuration(){return {apiVersion:'1',auth:{apple:this.options.appleEnabled!==false,email:!!this.email},features:{accountDeletion:!!this.email},limits:{assetBytes:this.options.maxAssetBytes??64*1024*1024}};}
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
    const p=object(input,['challengeId','identityToken','deviceId'],'apple.login');validateId(p.challengeId);
    requireInput(typeof p.identityToken==='string','identityToken');
    const c=this.db.raw.prepare('SELECT * FROM challenges WHERE challenge_id=?').get(p.challengeId) as {nonce:string;expires_at:number;used:number}|undefined;
    if(!c||c.used||c.expires_at<this.now())throw new BusinessError('UNAUTHENTICATED','登录请求已过期，请重试。');
    const apple=await this.options.verifyApple(p.identityToken,c.nonce);
    return this.db.transaction(()=>{
      const consumed=this.db.raw.prepare('UPDATE challenges SET used=1 WHERE challenge_id=? AND used=0 AND expires_at>=?').run(p.challengeId as string,this.now());
      if(consumed.changes!==1)throw new BusinessError('UNAUTHENTICATED','登录请求已使用。');
      let user=this.db.raw.prepare('SELECT user_id FROM users WHERE apple_subject=?').get(apple.sub) as {user_id:string}|undefined;
      if(!user){user={user_id:randomUUID()};this.db.raw.prepare('INSERT INTO users VALUES(?,?,?)').run(user.user_id,apple.sub,new Date(this.now()).toISOString());}
      const deviceId=typeof p.deviceId==='string'&&/^[-_A-Za-z0-9]{8,64}$/.test(p.deviceId)?p.deviceId:undefined;
      const session=createSession(this.db,user.user_id,deviceId,this.now());
      return {user:{userId:user.user_id},workspaceId:'account-'+user.user_id,...session};
    });
  }
  authenticate(header:string|undefined):CloudIdentity{
    if(!header?.startsWith('Bearer ')||header.length>512)throw new BusinessError('UNAUTHENTICATED','请先登录。');
    const r=this.db.raw.prepare('SELECT user_id FROM sessions WHERE token_hash=? AND expires_at>?').get(digest(header.slice(7)),this.now()) as {user_id:string}|undefined;
    if(!r)throw new BusinessError('UNAUTHENTICATED','登录已失效，请重新登录。');
    return {user:{userId:r.user_id},workspaceId:'account-'+r.user_id};
  }
  emailChange(identity:CloudIdentity){
    if(!this.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
    return this.email.emailChangeStatus(identity.user.userId);
  }
  async startEmailChange(identity:CloudIdentity,input:unknown){
    if(!this.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
    return this.email.startEmailChange(identity.user.userId,input);
  }
  confirmEmailChange(identity:CloudIdentity,input:unknown){
    if(!this.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
    return this.email.confirmEmailChange(identity.user.userId,input);
  }
  logout(header:string){this.db.raw.prepare('DELETE FROM sessions WHERE token_hash=?').run(digest(header.slice(7)));}
  account(identity:CloudIdentity):CloudIdentity{
    const account=this.db.raw.prepare('SELECT email,display_name FROM email_accounts WHERE user_id=?').get(identity.user.userId) as {email:string;display_name:string}|undefined;
    const profile=this.db.raw.prepare('SELECT display_name FROM account_profiles WHERE user_id=?').get(identity.user.userId) as {display_name:string}|undefined;
    const pending=this.db.raw.prepare('SELECT delete_after FROM account_deletions WHERE user_id=?').get(identity.user.userId) as {delete_after:number}|undefined;
    return account?{...identity,user:{...identity.user,displayName:profile?.display_name??account.display_name},email:account.email,provider:'email',...(pending?{deleteAfter:new Date(pending.delete_after).toISOString()}:{})}
      :{...identity,user:{...identity.user,...(profile?{displayName:profile.display_name}:{})},provider:'apple',...(pending?{deleteAfter:new Date(pending.delete_after).toISOString()}:{})};
  }
  profile(identity:CloudIdentity){
    const row=this.db.raw.prepare('SELECT display_name,region,age,school,bio,avatar_data_uri FROM account_profiles WHERE user_id=?').get(identity.user.userId) as {display_name:string;region:string;age:number|null;school:string;bio:string;avatar_data_uri:string|null}|undefined;
    const account=this.account(identity);
    return {displayName:row?.display_name??account.user.displayName??'',region:row?.region??'',age:row?.age??null,school:row?.school??'',bio:row?.bio??'',avatarDataUri:row?.avatar_data_uri??null,email:account.email??null};
  }
  updateProfile(identity:CloudIdentity,input:unknown){
    const p=object(input,['displayName','region','age','school','bio','avatarDataUri'],'profile');
    const field=(value:unknown,key:string,max:number,required=false)=>{
      requireInput(typeof value==='string'&&value.trim().length<=(max)&&(!required||value.trim().length>=1),`profile.${key}`);
      return (value as string).trim();
    };
    const displayName=field(p.displayName,'displayName',40,true),region=field(p.region,'region',80),school=field(p.school,'school',100),bio=field(p.bio,'bio',280);
    requireInput(p.age===null||(typeof p.age==='number'&&Number.isInteger(p.age)&&p.age>=1&&p.age<=120),'profile.age');
    let avatarDataUri:string|null=null;
    if(p.avatarDataUri!==null){
      requireInput(typeof p.avatarDataUri==='string'&&p.avatarDataUri.length<=450000&&/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(p.avatarDataUri),'profile.avatar');
      const bytes=Buffer.from((p.avatarDataUri as string).slice('data:image/jpeg;base64,'.length),'base64');
      requireInput(bytes.length<=320000&&bytes.length>=4&&bytes[0]===0xff&&bytes[1]===0xd8&&bytes[2]===0xff,'profile.avatar');
      avatarDataUri=p.avatarDataUri as string;
    }
    this.db.raw.prepare(`INSERT INTO account_profiles(user_id,display_name,region,age,school,bio,avatar_data_uri) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET display_name=excluded.display_name,region=excluded.region,age=excluded.age,school=excluded.school,bio=excluded.bio,avatar_data_uri=excluded.avatar_data_uri`)
      .run(identity.user.userId,displayName,region,p.age as number|null,school,bio,avatarDataUri);
    return this.profile(identity);
  }
  async requestAccountDeletion(identity:CloudIdentity){
    if(!this.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','当前账号暂不支持邮箱验证注销。');
    return this.email.requestDeletion(identity.user.userId);
  }
  deleteAccount(identity:CloudIdentity,code:unknown){
    if(!this.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','当前账号暂不支持邮箱验证注销。');
    const userId=identity.user.userId;
    this.email.confirmDeletion(userId,code);
    return this.db.transaction(()=>{
      const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
      if(account)this.db.raw.prepare('DELETE FROM email_codes WHERE email=?').run(account.email);
      const deleteAfter=this.now()+7*24*60*60*1000;
      this.db.raw.prepare('INSERT INTO account_deletions(user_id,requested_at,delete_after) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET requested_at=excluded.requested_at,delete_after=excluded.delete_after').run(userId,this.now(),deleteAfter);
      this.db.raw.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
      return {deletionScheduled:true,deleteAfter:new Date(deleteAfter).toISOString()};
    });
  }
  cancelAccountDeletion(identity:CloudIdentity){
    const pending=this.db.raw.prepare('SELECT delete_after FROM account_deletions WHERE user_id=?').get(identity.user.userId) as {delete_after:number}|undefined;
    if(pending&&pending.delete_after<=this.now())throw new BusinessError('UNAUTHENTICATED','注销冷静期已结束。');
    this.db.raw.prepare('DELETE FROM account_deletions WHERE user_id=?').run(identity.user.userId);
    return {cancelled:true};
  }
  purgeExpiredAccounts(){
    const due=this.db.raw.prepare('SELECT user_id FROM account_deletions WHERE delete_after<=?').all(this.now()) as {user_id:string}[];
    let deleted=0;
    for(const {user_id:userId} of due){
      this.db.transaction(()=>{
        const pending=this.db.raw.prepare('SELECT delete_after FROM account_deletions WHERE user_id=?').get(userId) as {delete_after:number}|undefined;
        if(!pending||pending.delete_after>this.now())return;
        const files=this.db.raw.prepare('SELECT object_key FROM assets WHERE user_id=?').all(userId) as {object_key:string}[];
        const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
        this.db.raw.prepare('DELETE FROM publications WHERE author_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM project_versions WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM operations WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM projects WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM library_backups WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM assets WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM sessions WHERE user_id=?').run(userId);
        if(account)this.db.raw.prepare('DELETE FROM email_codes WHERE email=?').run(account.email);
        this.db.raw.prepare('DELETE FROM email_accounts WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM account_deletions WHERE user_id=?').run(userId);
        this.db.raw.prepare('DELETE FROM users WHERE user_id=?').run(userId);
        for(const file of files)this.db.raw.prepare('INSERT OR IGNORE INTO deleted_objects(object_key) VALUES(?)').run(file.object_key);
        deleted++;
      });
    }
    let filesPending=0;
    const keys=this.db.raw.prepare('SELECT object_key FROM deleted_objects').all() as {object_key:string}[];
    for(const {object_key:key} of keys){
      try{unlinkSync(join(this.options.objectsPath,key));}
      catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT'){filesPending++;continue;}}
      this.db.raw.prepare('DELETE FROM deleted_objects WHERE object_key=?').run(key);
    }
    return {deleted,filesPending};
  }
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
        if(m.kind!=='delete')for(const asset of m.document.assets){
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
      const immutable=(item:typeof before[typeof key][number])=>{
        if('templatePlacements' in item && item.templatePlacements?.length===0){
          const {templatePlacements:_,...revision}=item;
          return canonical(revision);
        }
        return canonical(item);
      };
      const next=new Map(after[key].map(v=>[(v as unknown as Record<string,string>)[identifier],immutable(v)]));
      for(const item of before[key])requireInput(next.get((item as unknown as Record<string,string>)[identifier])===immutable(item),'history.immutable');
    }
  }
  getProject(identity:CloudIdentity,id:string,templateAware=true):CloudRecord{
    validateId(id);const p=this.db.raw.prepare('SELECT * FROM projects WHERE user_id=? AND project_id=?').get(identity.user.userId,id) as ProjectRow|undefined;
    if(!p)throw new BusinessError('NOT_FOUND','Cloud project not found.');
    const stored=JSON.parse(p.document_json) as CloudDocument;
    const document=templateAware?stored:legacyProject(stored);
    if(!document)throw new BusinessError('INVALID_INPUT','此项目使用了新版布光功能，请更新 App 后打开。');
    return {remoteVersion:p.remote_version,document};
  }
  listProjects(identity:CloudIdentity,cursor?:string,templateAware=true){
    if(cursor)validateId(cursor);
    const rows=this.db.raw.prepare('SELECT * FROM projects WHERE user_id=? AND project_id>? ORDER BY project_id LIMIT 51').all(identity.user.userId,cursor??'') as unknown as (ProjectRow&{project_id:string})[];
    const projects=rows.slice(0,50).flatMap(row=>{
      const stored=JSON.parse(row.document_json) as CloudDocument;
      const document=templateAware?stored:legacyProject(stored);
      return document?[{remoteVersion:row.remote_version,document}]:[];
    });
    // Advance by the database rows so a page containing only newer projects still makes progress.
    return {projects,...(rows.length>50?{nextCursor:rows[49].project_id}:{})};
  }
  backupLibrary(identity:CloudIdentity,input:unknown,templateAware=true){
    validateLibrarySnapshot(input);requireInput(input.workspaceId===identity.workspaceId,'library.workspace');
    return this.db.transaction(()=>{
      let snapshot=this.withoutDeletedLibraryItems(identity,input);
      if(!templateAware){
        const latest=this.listLibrary(identity)[0];
        if(latest){
          const current=this.readLibrary(identity,latest.backupId);
          const photoGroups=current.photoGroups.filter(group=>!isLegacyGroup(group));
          const presets=current.presets.filter(preset=>!isLegacyLibraryPreset(preset));
          const hiddenIds=new Set([...photoGroups.map(group=>group.id),...presets.map(preset=>preset.presetId)]);
          snapshot={...snapshot,
            photoGroups:[...snapshot.photoGroups.filter(group=>!hiddenIds.has(group.id)),...photoGroups],
            presets:[...snapshot.presets.filter(preset=>!hiddenIds.has(preset.presetId)),...presets],
            favorites:[...new Set([...snapshot.favorites,...current.favorites.filter(id=>hiddenIds.has(id))])],
          };
        }
      }
      validateLibrarySnapshot(snapshot);
      const document=canonical(snapshot);requireInput(Buffer.byteLength(document)<=1024*1024,'library.maxBytes');
      const fingerprint=digest(document);
      const old=this.db.raw.prepare('SELECT backup_id,created_at FROM library_backups WHERE user_id=? AND fingerprint=?').get(identity.user.userId,fingerprint) as {backup_id:string;created_at:string}|undefined;
      if(old)return {backupId:old.backup_id,createdAt:old.created_at};
      const backupId=randomUUID(),createdAt=new Date(this.now()).toISOString();
      this.db.raw.prepare('INSERT INTO library_backups VALUES(?,?,?,?,?)').run(backupId,identity.user.userId,fingerprint,document,createdAt);
      this.db.raw.prepare('DELETE FROM library_backups WHERE user_id=? AND backup_id NOT IN (SELECT backup_id FROM library_backups WHERE user_id=? ORDER BY created_at DESC,backup_id DESC LIMIT 20)').run(identity.user.userId,identity.user.userId);
      return {backupId,createdAt};
    });
  }
  listLibrary(identity:CloudIdentity){
    return this.db.raw.prepare('SELECT backup_id,created_at FROM library_backups WHERE user_id=? ORDER BY created_at DESC,backup_id DESC LIMIT 100').all(identity.user.userId).map(r=>({backupId:String(r.backup_id),createdAt:String(r.created_at)}));
  }
  readLibrary(identity:CloudIdentity,id:string,templateAware=true){
    validateId(id);const r=this.db.raw.prepare('SELECT document_json FROM library_backups WHERE user_id=? AND backup_id=?').get(identity.user.userId,id) as {document_json:string}|undefined;
    if(!r)throw new BusinessError('NOT_FOUND','Library backup not found.');
    const snapshot=this.withoutDeletedLibraryItems(identity,JSON.parse(r.document_json) as LibrarySnapshot);
    if(templateAware)return snapshot;
    const hiddenIds=new Set([
      ...snapshot.photoGroups.filter(group=>!isLegacyGroup(group)).map(group=>group.id),
      ...snapshot.presets.filter(preset=>!isLegacyLibraryPreset(preset)).map(preset=>preset.presetId),
    ]);
    return {...snapshot,photoGroups:snapshot.photoGroups.filter(group=>!hiddenIds.has(group.id)),
      presets:snapshot.presets.filter(preset=>!hiddenIds.has(preset.presetId)),favorites:snapshot.favorites.filter(id=>!hiddenIds.has(id))};
  }
  private withoutDeletedLibraryItems(identity:CloudIdentity,snapshot:LibrarySnapshot):LibrarySnapshot{
    const deleted=new Set((this.db.raw.prepare('SELECT item_id FROM library_deletions WHERE user_id=?').all(identity.user.userId) as {item_id:string}[]).map(row=>row.item_id));
    return {...snapshot,photoGroups:snapshot.photoGroups.filter(item=>!deleted.has(item.id)),presets:snapshot.presets.filter(item=>!deleted.has(item.presetId)),favorites:snapshot.favorites.filter(id=>!deleted.has(id))};
  }
  listLibraryDeletions(identity:CloudIdentity){
    return (this.db.raw.prepare('SELECT item_id FROM library_deletions WHERE user_id=?').all(identity.user.userId) as {item_id:string}[]).map(row=>row.item_id);
  }
  deleteLibraryItem(identity:CloudIdentity,id:string){
    validateId(id);
    return this.db.transaction(()=>{
      this.db.raw.prepare('INSERT OR IGNORE INTO library_deletions VALUES(?,?,?)').run(identity.user.userId,id,new Date(this.now()).toISOString());
      const backups=this.db.raw.prepare('SELECT backup_id,document_json FROM library_backups WHERE user_id=? ORDER BY created_at DESC,backup_id DESC').all(identity.user.userId) as {backup_id:string;document_json:string}[];
      for(const backup of backups){
        const snapshot=JSON.parse(backup.document_json) as LibrarySnapshot;
        const filtered=this.withoutDeletedLibraryItems(identity,snapshot);
        if(filtered.photoGroups.length!==snapshot.photoGroups.length||filtered.presets.length!==snapshot.presets.length||filtered.favorites.length!==snapshot.favorites.length){
          const document=canonical(filtered),fingerprint=digest(document);
          const duplicate=this.db.raw.prepare('SELECT backup_id FROM library_backups WHERE user_id=? AND fingerprint=? AND backup_id<>?').get(identity.user.userId,fingerprint,backup.backup_id) as {backup_id:string}|undefined;
          if(duplicate)this.db.raw.prepare('DELETE FROM library_backups WHERE backup_id=? AND user_id=?').run(backup.backup_id,identity.user.userId);
          else this.db.raw.prepare('UPDATE library_backups SET document_json=?,fingerprint=? WHERE backup_id=? AND user_id=?').run(document,fingerprint,backup.backup_id,identity.user.userId);
        }
      }
      return {deleted:true,itemId:id};
    });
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
  browse(query:string,cursor?:string,templateAware=true){
    requireInput(query.length<=120,'query');if(cursor)validateId(cursor);
    const legacyClause=templateAware?'':" AND json_extract(preset_json,'$.schemaVersion')<3 AND json_type(preset_json,'$.cylinderTemplate') IS NULL";
    const rows=this.db.raw.prepare("SELECT * FROM publications WHERE instr(lower(name),lower(?))>0 AND publication_id>?"+legacyClause+" ORDER BY publication_id LIMIT 51").all(query,cursor??'') as {publication_id:string;author_id:string;preset_json:string;name:string;published_at:string}[];
    return {presets:rows.slice(0,50).map(p=>{const v=JSON.parse(p.preset_json) as PresetRevisionDTO;return {publicationId:p.publication_id,authorId:p.author_id,presetId:v.presetId,presetRevisionId:v.presetRevisionId,name:p.name,publishedAt:p.published_at};}),...(rows.length>50?{nextCursor:rows[49].publication_id}:{})};
  }
  publicRevision(id:string,templateAware=true){
    validateId(id);const rows=this.db.raw.prepare("SELECT preset_json FROM publications WHERE json_extract(preset_json,'$.presetRevisionId')=?").get(id) as {preset_json:string}|undefined;
    if(!rows)throw new BusinessError('NOT_FOUND','Community version not found.');
    const preset=JSON.parse(rows.preset_json) as PresetRevisionDTO;
    if(!templateAware && !isLegacyPreset(preset))throw new BusinessError('INVALID_INPUT','此布光模板需要新版 App。');
    return preset;
  }
}
