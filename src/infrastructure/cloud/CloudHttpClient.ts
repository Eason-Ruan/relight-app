import {validateLibrarySnapshot,type LibrarySnapshot,type LibraryBackupSummary} from '../../features/cloud/library';
import type {CloudApi,CloudIdentity,CloudCredential,CloudMutation,CloudReceipt,CloudRecord,AppleChallenge} from '../../features/cloud/models/contracts';
import type {AssetDTO} from '../../features/assets/models/contracts';
import type {PresetRevisionDTO} from '../../features/preset/models/contracts';
import type {CommunityPresetDTO} from '../../features/community/models/contracts';
import {BusinessError,type BusinessErrorCode} from '../../core/models/errors';
import {requireInput,validateId,validatePresetRevision} from '../../core/models/validation';
import {validateCloudDocument,copy} from '../../features/cloud/validation';
export interface RequestLease{token:string;workspaceId:string;signal:AbortSignal;assertCurrent():void}
const assetChunkSize=128*1024;
const maxAssetBytes=64*1024*1024;
type AssetChunk={bytes:Uint8Array;start:number;total:number};
export interface AccountProfile{displayName:string;region:string;age:number|null;school:string;bio:string;avatarDataUri:string|null;email:string|null}
export class CloudHttpClient implements CloudApi{
  private readonly root:string;
  constructor(url:string,private readonly lease?:()=>RequestLease,private readonly http:typeof fetch=fetch,allowLocalHttp=false){
    const u=new URL(url),host=u.hostname;
    requireInput(!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/' ,'api.url');
    const local=host==='localhost'||host==='127.0.0.1'||host==='[::1]'||/^10\.\d+\.\d+\.\d+$/.test(host)||/^192\.168\.\d+\.\d+$/.test(host)||/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
    requireInput(u.protocol==='https:'||(allowLocalHttp&&local&&u.protocol==='http:'),'api.https');this.root=u.origin;
  }
  async request<T>(path:string,method='GET',body?:unknown,binary=false,publicRequest=false,rangeStart?:number):Promise<T>{
    const lease=publicRequest?undefined:this.lease?.();
    if(!publicRequest&&!lease)throw new BusinessError('UNAUTHENTICATED','请先登录。');
    lease?.assertCurrent();const controller=new AbortController();
    const abort=()=>controller.abort();lease?.signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,rangeStart!==undefined?120000:60000);
    try{
      const response=await this.http(this.root+path,{method,headers:{
        'X-Relight-Template-Version':'3',
        ...(lease?{Authorization:'Bearer '+lease.token}:{}),
        ...(rangeStart===undefined?{}:{Range:`bytes=${rangeStart}-${rangeStart+assetChunkSize-1}`}),
        ...(body!==undefined?{'Content-Type':body instanceof Uint8Array?'application/octet-stream':'application/json'}:{})},
        body:body===undefined?undefined:body instanceof Uint8Array?body as unknown as BodyInit:JSON.stringify(body),signal:controller.signal,redirect:'error'});
      lease?.assertCurrent();
      if(!response.ok){
        const error=await response.json().catch(()=>null) as {error?:{code?:string;message?:string}}|null;
        const code:BusinessErrorCode=response.status===401?'UNAUTHENTICATED':response.status===403?'FORBIDDEN':response.status===404?'NOT_FOUND':response.status===409&&error?.error?.code==='ASSET_UNAVAILABLE'?'ASSET_UNAVAILABLE':response.status===429?'RATE_LIMITED':response.status>=500?'NETWORK_FAILURE':'INVALID_INPUT';
        throw new BusinessError(code,error?.error?.message??(code==='UNAUTHENTICATED'?'登录已失效，请重新登录。':'云端请求失败。'),{status:response.status,code:error?.error?.code,requestId:response.headers.get('X-Request-Id')??undefined});
      }
      const data=binary?new Uint8Array(await response.arrayBuffer()):await response.json();
      lease?.assertCurrent();
      if(rangeStart!==undefined){
        const bytes=data as Uint8Array;
        if(response.status===200){
          requireInput(rangeStart===0&&bytes.length<=maxAssetBytes,'asset.download');
          return {bytes,start:0,total:bytes.length} as T;
        }
        const range=response.headers.get('Content-Range')?.match(/^bytes (\d+)-(\d+)\/(\d+)$/);
        const start=Number(range?.[1]),end=Number(range?.[2]),total=Number(range?.[3]);
        requireInput(response.status===206&&start===rangeStart&&total<=maxAssetBytes&&
          end===Math.min(start+assetChunkSize-1,total-1)&&bytes.length===end-start+1,'asset.download');
        return {bytes,start,total} as T;
      }
      return data as T;
    }catch(error){
      lease?.assertCurrent();if(error instanceof BusinessError)throw error;
      throw new BusinessError('NETWORK_FAILURE','网络连接失败，请稍后重试。');
    }finally{clearTimeout(timer);lease?.signal.removeEventListener('abort',abort);}
  }
  configuration(){return this.request<{apiVersion:string;auth:{apple:boolean;email?:boolean};features?:{accountDeletion?:boolean}}>('/v1/config','GET',undefined,false,true);}
  challenge(){return this.request<AppleChallenge>('/v1/auth/challenge','POST',undefined,false,true);}
  signIn(challengeId:string,identityToken:string,deviceId?:string){return this.request<CloudCredential>('/v1/auth/apple','POST',{challengeId,identityToken,...(deviceId?{deviceId}:{})},false,true);}
  registerEmail(displayName:string,email:string,password:string){return this.request<{verificationRequired:boolean;email:string}>('/v1/auth/email/register','POST',{displayName,email,password},false,true);}
  startEmailRegistration(email:string){return this.request<{verificationRequired:boolean;email:string}>('/v1/auth/email/register-start','POST',{email},false,true);}
  verifyEmailRegistration(email:string,code:string){return this.request<{email:string;registrationToken:string;expiresAt:string}>('/v1/auth/email/register-verify','POST',{email,code},false,true);}
  completeEmailRegistration(email:string,registrationToken:string,displayName:string,password:string,deviceId?:string){return this.request<CloudCredential>('/v1/auth/email/register-complete','POST',{email,registrationToken,displayName,password,...(deviceId?{deviceId}:{})},false,true);}
  resendEmail(email:string){return this.request<{verificationRequired:boolean;email:string}>('/v1/auth/email/resend','POST',{email},false,true);}
  verifyEmail(email:string,code:string,deviceId?:string){return this.request<CloudCredential>('/v1/auth/email/verify','POST',{email,code,...(deviceId?{deviceId}:{})},false,true);}
  signInEmail(email:string,password:string,deviceId?:string){return this.request<CloudCredential>('/v1/auth/email/login','POST',{email,password,...(deviceId?{deviceId}:{})},false,true);}
  requestEmailLoginCode(email:string){return this.request<{accepted:boolean;email:string}>('/v1/auth/email/login-code-start','POST',{email},false,true);}
  signInEmailWithCode(email:string,code:string,deviceId?:string){return this.request<CloudCredential>('/v1/auth/email/login-code-verify','POST',{email,code,...(deviceId?{deviceId}:{})},false,true);}
  requestPasswordReset(email:string){return this.request<{accepted:boolean}>('/v1/auth/email/request-reset','POST',{email},false,true);}
  resetPassword(email:string,code:string,newPassword:string){return this.request<{passwordChanged:boolean}>('/v1/auth/email/reset','POST',{email,code,newPassword},false,true);}
  identity(){return this.request<CloudIdentity>('/v1/me');}
  emailChangeStatus(){return this.request<{email:string;limit:number;used:number;remaining:number}>('/v1/account/email');}
  startEmailChange(newEmail:string){return this.request<{verificationRequired:boolean;email:string;limit:number;used:number;remaining:number}>('/v1/account/email/start','POST',{newEmail});}
  confirmEmailChange(newEmail:string,code:string){return this.request<{email:string;limit:number;used:number;remaining:number}>('/v1/account/email/verify','POST',{newEmail,code});}
  profile(){return this.request<AccountProfile>('/v1/profile');}
  updateProfile(input:Omit<AccountProfile,'email'>){return this.request<AccountProfile>('/v1/profile','PUT',input);}
  logout(){return this.request('/v1/session','DELETE');}
  requestAccountDeletion(){return this.request<{accepted:boolean}>('/v1/account/delete-code','POST');}
  deleteAccount(code:string){return this.request<{deletionScheduled:boolean;deleteAfter:string}>('/v1/account','DELETE',{code});}
  cancelAccountDeletion(){return this.request<{cancelled:boolean}>('/v1/account/deletion','DELETE');}
  async upload(metadata:AssetDTO,bytes:Uint8Array){
    requireInput(this.lease?.().workspaceId===metadata.workspaceId,'asset.workspace');
    const registered=await this.request<{assetId:string;objectKey:string;ready:boolean}>('/v1/assets','POST',metadata);
    requireInput(registered.assetId===metadata.assetId,'upload.assetId');validateId(registered.objectKey);
    if(registered.ready)return {assetId:registered.assetId,objectKey:registered.objectKey};
    const result=await this.request<{assetId:string;objectKey:string}>('/v1/assets/'+encodeURIComponent(metadata.assetId)+'/content','PUT',bytes);
    requireInput(result.assetId===metadata.assetId,'upload.assetId');validateId(result.objectKey);return result;
  }
  async download(id:string){
    validateId(id);
    const path='/v1/assets/'+encodeURIComponent(id)+'/content';
    const segment=async(start:number)=>{
      for(let attempt=0;;attempt++){
        try{return await this.request<AssetChunk>(path,'GET',undefined,true,false,start);}
        catch(error){
          if(!(error instanceof BusinessError)||error.code!=='NETWORK_FAILURE'||attempt>=2)throw error;
        }
      }
    };
    const first=await segment(0);
    if(first.bytes.length===first.total)return first.bytes;
    const bytes=new Uint8Array(first.total);
    bytes.set(first.bytes);
    for(let offset=first.bytes.length;offset<bytes.length;){
      const chunk=await segment(offset);
      requireInput(chunk.start===offset&&chunk.total===bytes.length,'asset.download');
      bytes.set(chunk.bytes,offset);
      offset+=chunk.bytes.length;
    }
    return bytes;
  }
  mutate(input:CloudMutation){return this.request<CloudReceipt>('/v1/sync/operations','POST',input);}
  async getProject(id:string){validateId(id);const r=await this.request<CloudRecord>('/v1/projects/'+encodeURIComponent(id));validateCloudDocument(r.document);validateId(r.remoteVersion);requireInput(r.document.project.projectId===id&&r.document.project.workspaceId===this.lease?.().workspaceId,'remote.project');return copy(r);}
  async listProjects(cursor?:string){
    const result=await this.request<{projects:readonly CloudRecord[];nextCursor?:string}>('/v1/projects'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
    requireInput(Array.isArray(result.projects),'projects');for(const r of result.projects){validateCloudDocument(r.document);validateId(r.remoteVersion);requireInput(r.document.project.workspaceId===this.lease?.().workspaceId,'remote.workspace');}
    return result;
  }
  backupLibrary(snapshot:LibrarySnapshot){validateLibrarySnapshot(snapshot);return this.request<LibraryBackupSummary>('/v1/library','POST',snapshot);}
  listLibrary(){return this.request<LibraryBackupSummary[]>('/v1/library');}
  listLibraryDeletions(){return this.request<string[]>('/v1/library/deletions');}
  deleteLibraryItem(id:string){validateId(id);return this.request<{deleted:boolean;itemId:string}>('/v1/library/items/'+encodeURIComponent(id),'DELETE');}
  async readLibrary(id:string){validateId(id);const s=await this.request<LibrarySnapshot>('/v1/library/'+encodeURIComponent(id));validateLibrarySnapshot(s);requireInput(s.workspaceId===this.lease?.().workspaceId,'library.workspace');return s;}
  browse(query:string,cursor?:string){return this.request<{presets:readonly CommunityPresetDTO[];nextCursor?:string}>('/v1/community?q='+encodeURIComponent(query)+(cursor?'&cursor='+encodeURIComponent(cursor):''));}
  async fetchRevision(id:string){validateId(id);const value=await this.request<PresetRevisionDTO>('/v1/community/revisions/'+encodeURIComponent(id));validatePresetRevision(value);requireInput(value.presetRevisionId===id,'community.version');return value;}
  publish(name:string,revision:PresetRevisionDTO){validatePresetRevision(revision);return this.request<{publicationId:string}>('/v1/community','POST',{name,revision});}
}
