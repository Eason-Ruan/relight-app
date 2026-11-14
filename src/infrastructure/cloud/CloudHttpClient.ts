import {validateLibrarySnapshot,type LibrarySnapshot,type LibraryBackupSummary} from '../../features/cloud/library';
import type {CloudApi,CloudIdentity,CloudCredential,CloudMutation,CloudReceipt,CloudRecord,AppleChallenge} from '../../features/cloud/models/contracts';
import type {AssetDTO} from '../../features/assets/models/contracts';
import type {PresetRevisionDTO} from '../../features/preset/models/contracts';
import type {CommunityPresetDTO} from '../../features/community/models/contracts';
import {BusinessError,type BusinessErrorCode} from '../../core/models/errors';
import {requireInput,validateId,validatePresetRevision} from '../../core/models/validation';
import {validateCloudDocument,copy} from '../../features/cloud/validation';
export interface RequestLease{token:string;workspaceId:string;signal:AbortSignal;assertCurrent():void}
export class CloudHttpClient implements CloudApi{
  private readonly root:string;
  constructor(url:string,private readonly lease?:()=>RequestLease,private readonly http:typeof fetch=fetch,allowLocalHttp=false){
    const u=new URL(url),host=u.hostname;
    requireInput(!u.username&&!u.password&&!u.search&&!u.hash&&u.pathname==='/' ,'api.url');
    const local=host==='localhost'||host==='127.0.0.1'||host==='[::1]'||/^10\.\d+\.\d+\.\d+$/.test(host)||/^192\.168\.\d+\.\d+$/.test(host)||/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host);
    requireInput(u.protocol==='https:'||(allowLocalHttp&&local&&u.protocol==='http:'),'api.https');this.root=u.origin;
  }
  async request<T>(path:string,method='GET',body?:unknown,binary=false,publicRequest=false):Promise<T>{
    const lease=publicRequest?undefined:this.lease?.();
    if(!publicRequest&&!lease)throw new BusinessError('UNAUTHENTICATED','请先登录。');
    lease?.assertCurrent();const controller=new AbortController();
    const abort=()=>controller.abort();lease?.signal.addEventListener('abort',abort,{once:true});
    const timer=setTimeout(abort,60000);
    try{
      const response=await this.http(this.root+path,{method,headers:{
        ...(lease?{Authorization:'Bearer '+lease.token}:{}),
        ...(body!==undefined?{'Content-Type':body instanceof Uint8Array?'application/octet-stream':'application/json'}:{})},
        body:body===undefined?undefined:body instanceof Uint8Array?body as unknown as BodyInit:JSON.stringify(body),signal:controller.signal,redirect:'error'});
      lease?.assertCurrent();
      if(!response.ok){
        const error=await response.json().catch(()=>null) as {error?:{code?:string}}|null;
        const code:BusinessErrorCode=response.status===401?'UNAUTHENTICATED':response.status===403?'FORBIDDEN':response.status===404?'NOT_FOUND':response.status===409&&error?.error?.code==='ASSET_UNAVAILABLE'?'ASSET_UNAVAILABLE':response.status===429?'RATE_LIMITED':response.status>=500?'NETWORK_FAILURE':'INVALID_INPUT';
        throw new BusinessError(code,code==='UNAUTHENTICATED'?'登录已失效，请重新登录。':'云端请求失败。',{status:response.status,code:error?.error?.code,requestId:response.headers.get('X-Request-Id')??undefined});
      }
      const data=binary?new Uint8Array(await response.arrayBuffer()):await response.json();
      lease?.assertCurrent();return data as T;
    }catch(error){
      lease?.assertCurrent();if(error instanceof BusinessError)throw error;
      throw new BusinessError('NETWORK_FAILURE','网络连接失败，请稍后重试。');
    }finally{clearTimeout(timer);lease?.signal.removeEventListener('abort',abort);}
  }
  configuration(){return this.request<{apiVersion:string;auth:{apple:boolean}}>('/v1/config','GET',undefined,false,true);}
  challenge(){return this.request<AppleChallenge>('/v1/auth/challenge','POST',undefined,false,true);}
  signIn(challengeId:string,identityToken:string){return this.request<CloudCredential>('/v1/auth/apple','POST',{challengeId,identityToken},false,true);}
  identity(){return this.request<CloudIdentity>('/v1/me');}
  logout(){return this.request('/v1/session','DELETE');}
  async upload(metadata:AssetDTO,bytes:Uint8Array){
    requireInput(this.lease?.().workspaceId===metadata.workspaceId,'asset.workspace');
    const registered=await this.request<{assetId:string;objectKey:string;ready:boolean}>('/v1/assets','POST',metadata);
    requireInput(registered.assetId===metadata.assetId,'upload.assetId');validateId(registered.objectKey);
    if(registered.ready)return {assetId:registered.assetId,objectKey:registered.objectKey};
    const result=await this.request<{assetId:string;objectKey:string}>('/v1/assets/'+encodeURIComponent(metadata.assetId)+'/content','PUT',bytes);
    requireInput(result.assetId===metadata.assetId,'upload.assetId');validateId(result.objectKey);return result;
  }
  download(id:string){validateId(id);return this.request<Uint8Array>('/v1/assets/'+encodeURIComponent(id)+'/content','GET',undefined,true);}
  mutate(input:CloudMutation){return this.request<CloudReceipt>('/v1/sync/operations','POST',input);}
  async getProject(id:string){validateId(id);const r=await this.request<CloudRecord>('/v1/projects/'+encodeURIComponent(id));validateCloudDocument(r.document);validateId(r.remoteVersion);requireInput(r.document.project.projectId===id&&r.document.project.workspaceId===this.lease?.().workspaceId,'remote.project');return copy(r);}
  async listProjects(cursor?:string){
    const result=await this.request<{projects:readonly CloudRecord[];nextCursor?:string}>('/v1/projects'+(cursor?'?cursor='+encodeURIComponent(cursor):''));
    requireInput(Array.isArray(result.projects),'projects');for(const r of result.projects){validateCloudDocument(r.document);validateId(r.remoteVersion);requireInput(r.document.project.workspaceId===this.lease?.().workspaceId,'remote.workspace');}
    return result;
  }
  backupLibrary(snapshot:LibrarySnapshot){validateLibrarySnapshot(snapshot);return this.request<LibraryBackupSummary>('/v1/library','POST',snapshot);}
  listLibrary(){return this.request<LibraryBackupSummary[]>('/v1/library');}
  async readLibrary(id:string){validateId(id);const s=await this.request<LibrarySnapshot>('/v1/library/'+encodeURIComponent(id));validateLibrarySnapshot(s);requireInput(s.workspaceId===this.lease?.().workspaceId,'library.workspace');return s;}
  browse(query:string,cursor?:string){return this.request<{presets:readonly CommunityPresetDTO[];nextCursor?:string}>('/v1/community?q='+encodeURIComponent(query)+(cursor?'&cursor='+encodeURIComponent(cursor):''));}
  async fetchRevision(id:string){validateId(id);const value=await this.request<PresetRevisionDTO>('/v1/community/revisions/'+encodeURIComponent(id));validatePresetRevision(value);requireInput(value.presetRevisionId===id,'community.version');return value;}
  publish(name:string,revision:PresetRevisionDTO){validatePresetRevision(revision);return this.request<{publicationId:string}>('/v1/community','POST',{name,revision});}
}
