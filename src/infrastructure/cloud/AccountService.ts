import type {AuthService,AuthSessionDTO} from '../../features/auth/models/contracts';
import type {CloudCredential} from '../../features/cloud/models/contracts';
import {BusinessError} from '../../core/models/errors';
import {requireInput,validateId,validateUTC} from '../../core/models/validation';
import {copy} from '../../features/cloud/validation';
import {SerialQueue} from '../storage/SqlDatabase';
import type {LocalStore} from '../storage/LocalStore';
import {CloudHttpClient,type RequestLease} from './CloudHttpClient';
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
  constructor(private readonly options:{guest:LocalStore;url:string;vault:CredentialVault;apple:AppleLogin;http?:typeof fetch;allowLocalHttp?:boolean}){
    this.currentStore=options.guest;this.state={state:'restoring',workspaceId:options.guest.workspace.workspaceId};
    this.publicClient=new CloudHttpClient(options.url,undefined,options.http,options.allowLocalHttp);
  }
  getSnapshot(){return copy(this.state);}
  get store(){return this.currentStore;}
  get guestStore(){return this.options.guest;}
  private publish(state:AuthSessionDTO){this.state=state;for(const f of this.listeners){try{f(copy(state));}catch{}}}
  private invalidate(){++this.epoch;this.controller.abort();this.controller=new AbortController();this.credential=undefined;this.currentStore=this.options.guest;}
  private validateCredential(c:CloudCredential){
    validateId(c.user.userId);requireInput(c.workspaceId==='account-'+c.user.userId,'credential.workspace');
    requireInput(typeof c.token==='string'&&/^[A-Za-z0-9_-]{43}$/.test(c.token),'credential.token');validateUTC(c.expiresAt);
    if(Date.parse(c.expiresAt)<=Date.now())throw new BusinessError('UNAUTHENTICATED','登录已过期。');
  }
  private async install(credential:CloudCredential,epoch:number){
    this.validateCredential(credential);
    const store=await this.options.guest.accountWorkspace(credential.user);
    if(epoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','账号已切换。');
    this.credential=copy(credential);this.currentStore=store;
    this.publish({state:'signedIn',workspaceId:store.workspace.workspaceId,user:credential.user});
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
      try{c=JSON.parse(saved);this.validateCredential(c);}catch{await this.options.vault.clear();this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});return this.getSnapshot();}
      // A validated, unexpired secure credential permits local offline work. Network restore is best effort.
      await this.install(c,epoch);
      try{const identity=await this.client().identity();requireInput(identity.user.userId===c.user.userId&&identity.workspaceId===c.workspaceId,'identity');}
      catch(error){
        if(epoch!==this.epoch)return this.getSnapshot();
        if(error instanceof BusinessError&&error.code==='UNAUTHENTICATED'){this.invalidate();await this.options.vault.clear();this.publish({state:'signedOut',workspaceId:this.options.guest.workspace.workspaceId});}
        else if(!(error instanceof BusinessError&&error.code==='NETWORK_FAILURE'))throw error;
      }
      return this.getSnapshot();
    });
  }
  signIn(input:{provider:'apple'}):Promise<AuthSessionDTO>{
    const requestedEpoch=this.epoch;
    return this.queue.run(async()=>{
      requireInput(input.provider==='apple','provider');
      if(requestedEpoch!==this.epoch)throw new BusinessError('SESSION_CHANGED','账号已切换。');
      const config=await this.publicClient.configuration();
      if(!config.auth.apple)throw new BusinessError('UNSUPPORTED_CAPABILITY','服务器尚未启用 Apple 登录，请先使用本机模式。');
      const challenge=await this.publicClient.challenge();
      const identity=await this.options.apple.identity(challenge.nonce,challenge.challengeId);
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
