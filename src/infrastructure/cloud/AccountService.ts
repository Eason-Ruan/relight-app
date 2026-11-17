import type {AuthService,AuthSessionDTO} from '../../features/auth/models/contracts';
import type {CloudCredential} from '../../features/cloud/models/contracts';
import {BusinessError} from '../../core/models/errors';
import {requireInput,validateId,validateUTC} from '../../core/models/validation';
import {copy} from '../../features/cloud/validation';
import {SerialQueue} from '../storage/SqlDatabase';
import type {LocalStore} from '../storage/LocalStore';
import {CloudHttpClient,type RequestLease,type AccountProfile} from './CloudHttpClient';
export interface CredentialVault{read():Promise<string|null>;write(value:string):Promise<void>;clear():Promise<void>}
export interface AppleLogin{identity(nonce:string,state:string):Promise<{identityToken:string;state:string|null}>}
export class AccountService implements AuthService{
  private state:AuthSessionDTO;
  private credential?:CloudCredential;
  private controller=new AbortController();
  private epoch=0;
  private readonly queue=new SerialQueue();
  private listeners=new Set<(s:AuthSessionDTO)=>void>();
  private currentStore:LocalStore;
  readonly publicClient:CloudHttpClient;
  constructor(private readonly options:{guest:LocalStore;url:string;vault:CredentialVault;apple?:AppleLogin;http?:typeof fetch;allowLocalHttp?:boolean;deviceId?:string}){
    this.currentStore=options.guest;this.state={state:'restoring',workspaceId:options.guest.workspace.workspaceId};
    this.publicClient=new CloudHttpClient(options.url,undefined,options.http,options.allowLocalHttp);
  }
  getSnapshot(){return copy(this.state);}
  get provider(){return this.credential?.provider??'apple';}
  get deviceId(){return this.options.deviceId;}
  get store(){return this.currentStore;}
  get guestStore(){return this.options.guest;}
  private publish(state:AuthSessionDTO){this.state=state;for(const f of this.listeners){try{f(copy(state));}catch{}}}
  private invalidate(){++this.epoch;this.controller.abort();this.controller=new AbortController();this.credential=undefined;this.currentStore=this.options.guest;}
  private validateCredential(c:CloudCredential,allowExpiredForLocalRestore=false){
    validateId(c.user.userId);requireInput(c.workspaceId==='account-'+c.user.userId,'credential.workspace');
    requireInput(typeof c.token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(c.token),'credential.token');validateUTC(c.expiresAt);
    if(!allowExpiredForLocalRestore&&Date.parse(c.expiresAt)<=Date.now())throw new BusinessError('UNAUTHENTICATED','登录已过期。');
  }
  private async install(credential:CloudCredential,epoch:number,allowExpiredForLocalRestore=false){
    this.validateCredential(credential,allowExpiredForLocalRestore);
    const store=await this.options.guest.accountWorkspace(credential.user);
    if(epoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','账号已切换。');
    this.credential=copy(credential);this.currentStore=store;
    this.publish({state:'signedIn',workspaceId:store.workspace.workspaceId,user:credential.user,...(credential.email?{email:credential.email}:{}),...(credential.deleteAfter?{deleteAfter:credential.deleteAfter}:{})});
  }
  lease():RequestLease{
    const credential=this.credential,epoch=this.epoch,signal=this.controller.signal;
    if(!credential||this.state.state!=='signedIn')throw new BusinessError('UNAUTHENTICATED','请先登录。');
    return {token:credential.token,workspaceId:credential.workspaceId,signal,assertCurrent:()=>{
      if(epoch!==this.epoch||signal.aborted||this.credential!==credential)throw new BusinessError('SESSION_CHANGED','账号已切换，旧请求已取消。');
    }};
  }
  client(){
    const lease=this.lease(),http=this.options.http??fetch;
    const authenticated:typeof fetch=async(input,init)=>{
      const response=await http(input,init);lease.assertCurrent();
      if(response.status===401){void this.signOut().catch(()=>undefined);}
      return response;
    };
    return new CloudHttpClient(this.options.url,()=>{lease.assertCurrent();return lease;},authenticated,this.options.allowLocalHttp);
  }
  restoreSession():Promise<AuthSessionDTO>{
    return this.queue.run(async()=>{
      this.invalidate();const epoch=this.epoch;this.publish({state:'restoring',workspaceId:this.currentStore.workspace.workspaceId});
      let saved:string|null;
      try{saved=await this.options.vault.read();}
      catch{
        if(epoch===this.epoch)this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});
        throw new BusinessError('STORAGE_FAILURE','无法读取安全凭据，可继续使用本机工作区。');
      }
      if(epoch!==this.epoch)return this.getSnapshot();
      if(!saved){this.publish({state:'signedOut',workspaceId:this.currentStore.workspace.workspaceId});return this.getSnapshot();}
      let c:CloudCredential;
      try{c=JSON.parse(saved);this.validateCredential(c,true);}catch{await this.options.vault.clear();this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});return this.getSnapshot();}
      // Open the account-scoped local workspace immediately. A cached credential is
      // only a local identity until the server validates it; cloud calls still use
      // the server token and an invalid session is revoked on reconnect.
      await this.install(c,epoch,true);
      void (async()=>{try{const identity=await this.client().identity();requireInput(identity.user.userId===c.user.userId&&identity.workspaceId===c.workspaceId,'identity');
        if(identity.deleteAfter!==this.credential?.deleteAfter&&this.credential){
          if(identity.deleteAfter)this.credential.deleteAfter=identity.deleteAfter;else delete this.credential.deleteAfter;
          await this.options.vault.write(JSON.stringify(this.credential));
          this.publish({state:'signedIn',workspaceId:this.currentStore.workspace.workspaceId,user:this.credential.user,
            ...(this.credential.email?{email:this.credential.email}:{}),
            ...(identity.deleteAfter?{deleteAfter:identity.deleteAfter}:{})});
        }
      }
      catch(error){
        if(epoch!==this.epoch)return;
        if(error instanceof BusinessError&&error.code==='UNAUTHENTICATED')await this.signOut().catch(()=>undefined);
        // A transient network or server failure must not block local work.
      }})().catch(()=>undefined);
      return this.getSnapshot();
    });
  }
  signIn(input:{provider:'apple'}):Promise<AuthSessionDTO>{
    const requestedEpoch=this.epoch;
    return this.queue.run(async()=>{
      requireInput(input.provider==='apple','provider');
      if(requestedEpoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','账号已切换。');
      const apple=this.options.apple;
      if(!apple)throw new BusinessError('UNSUPPORTED_CAPABILITY','此版本未启用 Apple 登录。');
      const config=await this.publicClient.configuration();
      if(!config.auth.apple)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用 Apple 登录，请先使用本机模式。');
      const challenge=await this.publicClient.challenge();
      const identity=await apple.identity(challenge.nonce,challenge.challengeId);
      requireInput(identity.state===challenge.challengeId&&typeof identity.identityToken==='string','apple.state');
      const credential=await this.publicClient.signIn(challenge.challengeId,identity.identityToken);
      this.validateCredential(credential);
      if(requestedEpoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','登录已取消。');
      // Stop old account requests before changing the secure credential.
      this.invalidate();const epoch=this.epoch;
      try{await this.options.vault.write(JSON.stringify(credential));await this.install(credential,epoch);}
      catch(error){this.invalidate();await this.options.vault.clear();this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});throw error;}
      return this.getSnapshot();
    });
  }
  private acceptEmailCredential(credential:CloudCredential,requestedEpoch:number):Promise<AuthSessionDTO>{
    return this.queue.run(async()=>{
      this.validateCredential(credential);
      if(requestedEpoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','登录已取消。');
      this.invalidate();const epoch=this.epoch;
      try{await this.options.vault.write(JSON.stringify(credential));}
      catch{
        this.invalidate();await this.options.vault.clear().catch(()=>undefined);
        this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});
        throw new BusinessError('STORAGE_FAILURE','无法在此设备安全保存登录信息，请检查 iOS 应用签名后重试。');
      }
      try{await this.install(credential,epoch);}
      catch(error){this.invalidate();await this.options.vault.clear().catch(()=>undefined);this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});throw error;}
      return this.getSnapshot();
    });
  }
  async registerEmail(input:{displayName:string;email:string;password:string}){
    const config=await this.publicClient.configuration();
    if(!config.auth.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
    return this.publicClient.registerEmail(input.displayName,input.email,input.password);
  }
  async startEmailRegistration(email:string){
    const config=await this.publicClient.configuration();
    if(!config.auth.email)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用邮箱登录。');
    return this.publicClient.startEmailRegistration(email);
  }
  verifyEmailRegistration(email:string,code:string){return this.publicClient.verifyEmailRegistration(email,code);}
  async completeEmailRegistration(email:string,registrationToken:string,displayName:string,password:string){
    const epoch=this.epoch,credential=await this.publicClient.completeEmailRegistration(email,registrationToken,displayName,password,this.deviceId);
    try{return await this.acceptEmailCredential(credential,epoch);}
    catch(error){
      if(error instanceof BusinessError&&error.code==='STORAGE_FAILURE')
        throw new BusinessError('STORAGE_FAILURE','账号已创建，但此设备无法保存登录信息。修复 iOS 签名后请切换到登录。');
      throw error;
    }
  }
  resendEmail(email:string){return this.publicClient.resendEmail(email);}
  async verifyEmail(email:string,code:string){
    const epoch=this.epoch,credential=await this.publicClient.verifyEmail(email,code,this.deviceId);
    return this.acceptEmailCredential(credential,epoch);
  }
  async signInEmail(email:string,password:string){
    const epoch=this.epoch,credential=await this.publicClient.signInEmail(email,password,this.deviceId);
    return this.acceptEmailCredential(credential,epoch);
  }
  requestEmailLoginCode(email:string){return this.publicClient.requestEmailLoginCode(email);}
  async signInEmailWithCode(email:string,code:string){
    const epoch=this.epoch,credential=await this.publicClient.signInEmailWithCode(email,code,this.deviceId);
    return this.acceptEmailCredential(credential,epoch);
  }
  requestPasswordReset(email:string){return this.publicClient.requestPasswordReset(email);}
  resetPassword(email:string,code:string,newPassword:string){return this.publicClient.resetPassword(email,code,newPassword);}
  account(){return this.client().identity();}
  profile(){return this.client().profile();}
  emailChangeStatus(){return this.client().emailChangeStatus();}
  startEmailChange(newEmail:string){return this.client().startEmailChange(newEmail);}
  confirmEmailChange(newEmail:string,code:string){return this.client().confirmEmailChange(newEmail,code);}
  async updateProfile(input:Omit<AccountProfile,'email'>){
    const result=await this.client().updateProfile(input);
    if(this.credential&&this.state.state==='signedIn'){
      this.credential.user={...this.credential.user,displayName:result.displayName};
      await this.options.vault.write(JSON.stringify(this.credential));
      this.publish({...this.state,user:{...this.state.user,displayName:result.displayName}});
    }
    return result;
  }
  requestAccountDeletion(){return this.client().requestAccountDeletion();}
  async deleteAccount(code:string){
    const result=await this.client().deleteAccount(code);
    await this.signOut();
    return result;
  }
  async cancelAccountDeletion(){
    const result=await this.client().cancelAccountDeletion();
    if(this.credential&&this.state.state==='signedIn'){
      const updated={...this.credential};delete updated.deleteAfter;
      await this.options.vault.write(JSON.stringify(updated));delete this.credential.deleteAfter;
      this.publish({state:'signedIn',workspaceId:this.state.workspaceId,user:this.state.user,...(this.state.email?{email:this.state.email}:{})});
    }
    return result;
  }
  async signOut():Promise<void>{
    const c=this.credential;
    const oldClient=c?new CloudHttpClient(this.options.url,()=>({token:c.token,workspaceId:c.workspaceId,signal:new AbortController().signal,assertCurrent:()=>{}}),this.options.http,this.options.allowLocalHttp):undefined;
    // Start revocation with the old lease, then invalidate immediately; local sign-out never waits on a network.
    const revoke=oldClient?.logout().catch(()=>undefined);
    this.invalidate();this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});
    await this.queue.run(()=>this.options.vault.clear());void revoke;
  }
  observeSession(listener:(session:AuthSessionDTO)=>void){
    this.listeners.add(listener);listener(this.getSnapshot());return()=>{this.listeners.delete(listener);};
  }
}
