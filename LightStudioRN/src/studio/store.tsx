import AsyncStorage from '@react-native-async-storage/async-storage';
import React,{createContext,useCallback,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,AppState,Modal,Platform,Pressable,Text,View} from 'react-native';
import {Directory,File,Paths} from 'expo-file-system';
import * as Crypto from 'expo-crypto';
import * as Device from 'expo-device';
import {ImageManipulator,SaveFormat} from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import {ProjectBridge,PhotoPlanService,isLiveCameraPlan,photoLightsToSnapshot,type LocalStore} from '@relight/mobile';
import {createApplicationServices,accountCloudServices,type AuthSessionDTO,type AccountService,type AccountProfile} from '@relight/cloud';
import {templates,type LightingProject,type LightingTemplate,type MediaSource} from './data';
import {pullCloudProjects} from './cloud-download';
type AccountUser={user:{userId:string;displayName?:string};workspaceId:string};
const localRoot=createApplicationServices(undefined,Platform.OS==='ios'&&!Device.isDevice);
export type AccessMode='signedOut'|'email';
export type ConnectionState='checking'|'online'|'offline';
export type NetworkNotice='offline'|'syncing'|'synced'|'restored'|null;
export type CloudDownloadState='idle'|'loading'|'error';
type Context={
  ready:boolean;authReady:boolean;appleUser:AccountUser|null;appleError:string|null;
  connectionState:ConnectionState;networkNotice:NetworkNotice;isOnline:boolean;requireOnline(feature?:string):boolean;
  cloudProvider:'apple'|'email'|null;
  accessMode:AccessMode;
  projects:LightingProject[];favorites:string[];subjectTemplates:LightingTemplate[];
  localStore:LocalStore|null;dataError:string|null;
  pendingProjectCount:number;pendingLibrary:boolean;lastUploadAt:string|null;syncBusy:boolean;
  cloudDownloadState:CloudDownloadState;
  conflicts:{opId:string;projectId:string}[];
  refreshUploadStatus():Promise<void>;uploadNow(projectIds:string[]):Promise<{projects:number;plans:boolean;remaining:number}>;
  /** 手动拉取云端项目，返回新下载的项目数。 */
  refreshCloudProjects():Promise<number>;
  resolveConflict(opId:string,resolution:'local'|'remote'):Promise<void>;
  cloudAuth:AccountService|null;cloudSession:AuthSessionDTO|null;cloud:ReturnType<typeof accountCloudServices>|null;
  accountProfile:AccountProfile|null;refreshAccountProfile():Promise<void>;
  getProject(id:string):LightingProject|undefined;getTemplate(id:string):LightingTemplate|undefined;
  choosePhoto():Promise<string|null>;
  createProject(source:MediaSource,templateId?:string):Promise<string|null>;
  importPhoto(uri:string,mimeType?:string,templateId?:string):Promise<string|null>;
  updateProject(id:string,patch:Partial<LightingProject>):Promise<void>;
  duplicateProject(id:string):void;deleteProject(id:string):Promise<void>;deletePlan(id:string):Promise<void>;makeProjectLocal(id:string):Promise<void>;
  toggleFavorite(id:string):boolean;applyTemplate(id:string,templateId:string):Promise<void>;savePlan(id:string,name:string):Promise<void>;
  signOut():Promise<void>;
};
const StudioContext=createContext<Context|null>(null);
const showError=(error:unknown)=>Alert.alert('操作未完成',error instanceof Error?error.message:'请重试。');
/** 本机数据库版本比当前应用新时（例如之前装过更新版本），删掉本机库重新初始化；云端数据不受影响。 */
const isSchemaTooNew=(message:string)=>/newer application/i.test(message)||/UNSUPPORTED_SCHEMA_VERSION/i.test(message);
async function resetLocalDatabase(){
  const dir=new Directory(Paths.document,'SQLite');
  for(const name of ['relight-projects.sqlite','relight-projects.sqlite-wal','relight-projects.sqlite-shm']){
    const file=new File(dir,name);
    if(file.exists)file.delete();
  }
}
/** 把内置模板的文字描述变成真实灯光参数；没有参数时返回 null。 */
function templateSnapshot(templateId:string){
  const template=templates.find(item=>item.id===templateId);
  if(!template?.lights?.length)return null;
  const lights=template.lights.map((light,index)=>({
    id:`template-${template.id}-${index}`,
    u:light.u,v:light.v,zPreview:light.depth,intensity:light.intensity,
    rgb:(light.rgb??[1,1,1]) as [number,number,number],
    kind:light.kind,enabled:true,
    ...(light.areaWidth===undefined?{}:{areaWidth:light.areaWidth}),
    ...(light.areaHeight===undefined?{}:{areaHeight:light.areaHeight}),
    ...(light.softness===undefined?{}:{softness:light.softness}),
    ...(light.coneAngleDeg===undefined?{}:{coneAngleDeg:light.coneAngleDeg}),
    ...(light.colorTemperatureK===undefined?{}:{colorTemperatureK:light.colorTemperatureK}),
  }));
  return {...photoLightsToSnapshot(lights),ambientExposure:template.ambientExposure??0.5};
}
const uploadScopeKey=(scope:LocalStore)=>scope.workspace.workspaceId+'.'+encodeURIComponent(process.env.EXPO_PUBLIC_API_URL?.trim()??'');
const uploadHashKey=(scope:LocalStore)=>'relight.manual-upload.library.'+uploadScopeKey(scope);
const uploadedAtKey=(scope:LocalStore)=>'relight.manual-upload.at.'+uploadScopeKey(scope);
const planDeletionKey=(scope:LocalStore)=>'relight.library-deletions.'+uploadScopeKey(scope);
export function StudioProvider({children}:{children:React.ReactNode}){
  const [ready,setReady]=useState(false),[authReady,setAuthReady]=useState(false);
  const [appleUser,setAppleUser]=useState<AccountUser|null>(null),[appleError,setAppleError]=useState<string|null>(null);
  const [localStore,setLocalStore]=useState<LocalStore|null>(null),[dataError,setDataError]=useState<string|null>(null);
  const [bootKey,setBootKey]=useState(0);
  const [projects,setProjects]=useState<LightingProject[]>([]),[personalTemplates,setPersonalTemplates]=useState<LightingTemplate[]>([]);
  const [favorites,setFavorites]=useState<string[]>([]);
  const [cloudAuth,setCloudAuth]=useState<AccountService|null>(null),[cloudSession,setCloudSession]=useState<AuthSessionDTO|null>(null);
  const [accountProfile,setAccountProfile]=useState<AccountProfile|null>(null);
  const profileOwner=useRef<string|null>(null);
  const [recoveryBusy,setRecoveryBusy]=useState(false);
  const [cloudProvider,setCloudProvider]=useState<'apple'|'email'|null>(null);
  const [cloud,setCloud]=useState<ReturnType<typeof accountCloudServices>|null>(null);
  const [connectionState,setConnectionState]=useState<ConnectionState>('checking');
  const [networkNotice,setNetworkNotice]=useState<NetworkNotice>(null);
  const connectionRef=useRef<ConnectionState>('checking');
  const [pendingProjectCount,setPendingProjectCount]=useState(0);
  const [pendingLibrary,setPendingLibrary]=useState(false);
  const [lastUploadAt,setLastUploadAt]=useState<string|null>(null);
  const [syncBusy,setSyncBusy]=useState(false);
  const [cloudDownloadState,setCloudDownloadState]=useState<CloudDownloadState>('idle');
  const [conflicts,setConflicts]=useState<{opId:string;projectId:string}[]>([]);
  const syncBusyRef=useRef(false);
  const statusRequest=useRef(0);
  const libraryWrites=useRef<Promise<void>>(Promise.resolve());
  const planDeletionWrites=useRef<Promise<void>>(Promise.resolve());
  const noticeTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined);
  const current=useRef<LocalStore|null>(null);
  const updatePlanDeletionQueue=(scope:LocalStore,update:(ids:string[])=>string[])=>{
    const task=planDeletionWrites.current.then(async()=>{
      const raw=await AsyncStorage.getItem(planDeletionKey(scope));
      const ids:string[]=raw?JSON.parse(raw):[];
      await AsyncStorage.setItem(planDeletionKey(scope),JSON.stringify(update(ids)));
    });
    planDeletionWrites.current=task.catch(()=>{});
    return task;
  };
  const accessMode:AccessMode=appleUser?'email':'signedOut';
  const showRecoveredNotice=(notice:Extract<NetworkNotice,'synced'|'restored'>)=>{
    if(noticeTimer.current)clearTimeout(noticeTimer.current);
    setNetworkNotice(notice);
    noticeTimer.current=setTimeout(()=>setNetworkNotice(currentNotice=>currentNotice===notice?null:currentNotice),10000);
  };
  const requireOnline=(feature='此功能')=>{
    if(connectionRef.current!=='offline')return true;
    Alert.alert('当前为本地状态',`${feature}需要联网后使用。项目和个人灯光方案仍可在本机编辑；联网后请到“权限与设置”手动上传。`);
    return false;
  };
  useEffect(()=>{
    let active=true;
    let interval:ReturnType<typeof setInterval>|undefined;
    let appStateSubscription:{remove():void}|undefined;
    const check=async()=>{
      const apiUrl=process.env.EXPO_PUBLIC_API_URL?.trim().replace(/\/+$/,'');
      if(!apiUrl){
        connectionRef.current='offline';setConnectionState('offline');setNetworkNotice('offline');return;
      }
      const controller=new AbortController();
      const timeout=setTimeout(()=>controller.abort(),6000);
      try{
        const response=await fetch(apiUrl+'/health',{method:'GET',signal:controller.signal,headers:{Accept:'application/json'}});
        if(!response.ok)throw new Error('health');
        if(!active)return;
        const previous=connectionRef.current;
        connectionRef.current='online';setConnectionState('online');
        if(previous==='offline'){
          showRecoveredNotice('restored');
        }else if(previous==='checking')setNetworkNotice(null);
      }catch{
        if(!active)return;
        if(noticeTimer.current)clearTimeout(noticeTimer.current);
        connectionRef.current='offline';setConnectionState('offline');setNetworkNotice('offline');
      }finally{clearTimeout(timeout);}
    };
    void check();
    interval=setInterval(()=>{if(AppState.currentState==='active')void check();},12000);
    appStateSubscription=AppState.addEventListener('change',state=>{if(state==='active')void check();});
    return()=>{active=false;if(interval)clearInterval(interval);appStateSubscription?.remove();if(noticeTimer.current)clearTimeout(noticeTimer.current);};
  },[]);
  useEffect(()=>{
    let active=true;let stop:(()=>void)|undefined;
    void (async()=>{
      try{
        const root=await localRoot();if(!active)return;
        setCloudAuth(root.auth);
        if(root.auth){
          stop=root.auth.observeSession(session=>{
            if(!active)return;
            const nextOwner=session.state==='signedIn'?session.user.userId:null;
            if(profileOwner.current!==nextOwner){profileOwner.current=nextOwner;setAccountProfile(null);}
            current.current=null;setCloudSession(session);
            setCloudProvider(session.state==='signedIn'?root.auth!.provider:null);
            setAppleUser(session.state==='signedIn'?{user:session.user,workspaceId:session.workspaceId}:null);
          });
          await root.auth.restoreSession();
        }
      }catch(e){if(active)setAppleError(e instanceof Error?e.message:'账号恢复失败，可继续本机使用。');}
      finally{if(active)setAuthReady(true);}
    })();
    return()=>{active=false;stop?.();};
  },[]);
  const profileUserId=cloudSession?.state==='signedIn'?cloudSession.user.userId:null;
  useEffect(()=>{
    let active=true;
    if(cloudAuth&&profileUserId&&connectionState==='online')void cloudAuth.profile().then(profile=>{if(active&&cloudAuth.getSnapshot().state==='signedIn')setAccountProfile(profile);}).catch(()=>{});
    return()=>{active=false;};
  },[cloudAuth,profileUserId,connectionState]);
  const refreshAccountProfile=async()=>{
    if(!cloudAuth||!profileUserId)return;
    const profile=await cloudAuth.profile();
    if(cloudAuth.getSnapshot().state==='signedIn')setAccountProfile(profile);
  };
  const refreshUploadStatus=useCallback(async(scope:LocalStore|null=current.current)=>{
    if(!scope)return;
    const request=++statusRequest.current;
    let localOnly=0,cursor:string|undefined;
    do{
      const page=await scope.projects.list(scope.workspace.workspaceId,cursor,100);
      localOnly+=page.projects.filter(project=>project.syncMode==='localOnly').length;
      cursor=page.nextCursor;
    }while(cursor);
    const pending=await scope.syncQueue.listPending(scope.workspace.workspaceId);
    const snapshot=await scope.library.snapshot();
    const hash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(snapshot));
    const [savedHash,uploadedAt]=await Promise.all([AsyncStorage.getItem(uploadHashKey(scope)),AsyncStorage.getItem(uploadedAtKey(scope))]);
    if(current.current!==scope||request!==statusRequest.current)return;
    setPendingProjectCount(pending.length+localOnly);
    setConflicts(pending.filter(op=>op.state==='conflict').map(op=>({opId:op.opId,projectId:op.projectId})));
    setPendingLibrary(savedHash!==hash&&(savedHash!==null||snapshot.photoGroups.length>0||snapshot.presets.length>0||snapshot.favorites.length>0));
    setLastUploadAt(uploadedAt);
  },[]);
  useEffect(()=>{
    if(!authReady)return;
    let active=true;let stop:(()=>void)|undefined,stopPresets:(()=>void)|undefined;
    let sequence=0;current.current=null;
    void localRoot().then(root=>{
      if(!active)return;
      setReady(false);setProjects([]);setPersonalTemplates([]);setFavorites([]);
      const signedIn=root.auth?.getSnapshot().state==='signedIn';
      const scope=signedIn?root.auth!.store:root.guest;
      const cloudServices=signedIn?accountCloudServices(root.auth!):null;
      setCloud(cloudServices);
      current.current=scope;setLocalStore(scope);
      setPendingProjectCount(0);setPendingLibrary(false);setLastUploadAt(null);setConflicts([]);
      const refresh=async()=>{
        const request=++sequence;
        try{
          const items=await new ProjectBridge(scope).list();
          const page=await scope.presets.listMine(scope.workspace.workspaceId,undefined,100);
          const groups=await scope.photoGroups.list();
          const savedFavorites=await scope.library.favorites();
          const spatialPlans:LightingTemplate[]=await Promise.all(page.presets.map(async p=>{
            const revision=await scope.presets.getRevision(p.headPresetRevisionId);
            if(revision.cylinderTemplate)return {id:p.presetId,name:p.name,category:'主体布光',tags:['布光模板'],summary:'围绕主体在照片或实时相机中还原灯位',guide:'摆放、缩放并旋转主体圆柱，再预览灯光',lightCount:revision.cylinderTemplate.lights.length,style:'soft',isPersonal:true,kind:'cylinder',updatedAt:revision.createdAt};
            const portable=isLiveCameraPlan(revision);
            return {id:p.presetId,name:p.name,category:portable?'实时布光':'个人',tags:[portable?'实时灯光方案':'空间模板'],summary:portable?'在新的相机画面复用灯位和参数':'已保存的空间模板',guide:portable?'以当前相机位置还原灯位，可在新场景继续调整':'应用需要场景参考和转换算法',lightCount:revision.lightIntents.length,style:'soft',isPersonal:true,updatedAt:revision.createdAt};
          }));
          const photoPlans:LightingTemplate[]=groups.map(g=>({id:g.id,name:g.name,category:'图片布局',tags:['个人图片灯光组'],summary:'按图片相对坐标复用灯位和参数',guide:'选择图片后可继续调整；当前不生成重打光成片',lightCount:g.lights.length,style:'soft',isPersonal:true,updatedAt:g.createdAt}));
          const recentPlans=[...spatialPlans,...photoPlans].sort((a,b)=>(b.updatedAt??'').localeCompare(a.updatedAt??''));
          if(!active||request!==sequence)return;
          const visible=await Promise.all(items.map(async item=>item.source!=='camera'||!!(await scope.projects.get(item.id)).headRevisionId));
          if(!active||request!==sequence)return;
          setProjects(items.filter((_,index)=>visible[index]));setPersonalTemplates(recentPlans);
          setFavorites(savedFavorites);setDataError(null);
        }catch(e){if(active)setDataError(e instanceof Error?e.message:'资料库读取失败。');}
        finally{if(active)setReady(true);}
      };
      stop=scope.events.subscribe(()=>{void refresh();void refreshUploadStatus(scope).catch(()=>{});});
      stopPresets=scope.presetEvents.subscribe(()=>{void refresh();void refreshUploadStatus(scope).catch(()=>{});});
      void refresh();
      void refreshUploadStatus(scope).catch(()=>{});
      void AsyncStorage.getItem('relight.favorites.'+scope.workspace.workspaceId).then(async raw=>{
        if(!active||!raw)return;const value:unknown=JSON.parse(raw);
        if(Array.isArray(value)&&value.every(v=>typeof v==='string'))await scope.library.setFavorites(value,true);
      }).catch(()=>{});
    }).catch(e=>{
      if(!active)return;
      const message=e instanceof Error?e.message:String(e);
      setDataError(message);setReady(true);
      if(isSchemaTooNew(message)){
        Alert.alert('本机数据版本不兼容',`这台设备上的本机数据库由更新版本的应用创建（${message.replace(/^.*?schema /,'schema ')}）。\n\n重置后会清空本机的项目与收藏，云端数据不受影响，登录后可重新下载。`, [
          {text:'稍后再说',style:'cancel'},
          {text:'重置本机数据',style:'destructive',onPress:()=>{void (async()=>{
            try{await resetLocalDatabase();setDataError(null);setBootKey(key=>key+1);}
            catch(failure){showError(failure);}
          })();}},
        ]);
      }
    });
    return()=>{active=false;stop?.();stopPresets?.();};
  },[authReady,appleUser,cloudSession,refreshUploadStatus,bootKey]);
  useEffect(()=>{
    if(!cloud||!localStore||!localStore.workspace.accountUserId||!cloudAuth||connectionState!=='online'){
      return;
    }
    const scope=localStore,services=cloud;
    let active=true,timer:ReturnType<typeof setTimeout>|undefined;
    const schedule=(delay:number)=>{
      if(timer)clearTimeout(timer);
      timer=setTimeout(()=>{timer=undefined;void run();},delay);
    };
    const run=async()=>{
      if(!active||current.current!==scope||cloudAuth.getSnapshot().state!=='signedIn')return;
      if(AppState.currentState==='background'){schedule(60000);return;}
      if(syncBusyRef.current){schedule(3000);return;}
      syncBusyRef.current=true;setSyncBusy(true);setCloudDownloadState('loading');
      const assertCurrent=()=>{
        if(!active||current.current!==scope||cloudAuth.getSnapshot().state!=='signedIn')throw new Error('账号已切换。');
      };
      const restoreLibrary=async()=>{
        await libraryWrites.current;
        await planDeletionWrites.current;
        assertCurrent();
        // Finish durable deletions before reading a cloud snapshot. Otherwise an old
        // backup can bring a plan back while the delete request is still pending.
        const pendingRaw=await AsyncStorage.getItem(planDeletionKey(scope));
        const pendingIds:string[]=pendingRaw?JSON.parse(pendingRaw):[];
        for(const id of pendingIds){
          assertCurrent();
          await services.client.deleteLibraryItem(id);
          await updatePlanDeletionQueue(scope,items=>items.filter(item=>item!==id));
        }
        const backups=await services.client.listLibrary();
        if(backups.length){
          assertCurrent();
          const backup=await services.client.readLibrary(backups[0].backupId);
          const raw=await AsyncStorage.getItem(planDeletionKey(scope));
          const deleting=new Set<string>(raw?JSON.parse(raw):[]);
          const safeBackup={...backup,
            photoGroups:backup.photoGroups.filter(item=>!deleting.has(item.id)),
            presets:backup.presets.filter(item=>!deleting.has(item.presetId)),
            favorites:backup.favorites.filter(id=>!deleting.has(id))};
          const before=await scope.library.snapshot();
          const beforeHash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(before));
          const uploadedHash=await AsyncStorage.getItem(uploadHashKey(scope));
          const empty=!before.photoGroups.length&&!before.presets.length&&!before.favorites.length;
          const clean=uploadedHash===beforeHash||(uploadedHash===null&&empty);
          assertCurrent();
          await scope.library.mergeCloudBackup(backups[0].backupId,safeBackup,clean);
          if(clean){
            const afterHash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(await scope.library.snapshot()));
            if(active&&current.current===scope)await AsyncStorage.setItem(uploadHashKey(scope),afterHash);
          }
        }
      };
      // 方案、收藏和照片灯光组保存成整库快照；必须在本机恢复完成后再上传，
      // 否则新设备会用空资料库覆盖云端备份。项目走逐条同步，不在这里处理。
      const uploadLibrary=async()=>{
        await libraryWrites.current;
        assertCurrent();
        const snapshot=await scope.library.snapshot();
        if(!snapshot.presets.length&&!snapshot.photoGroups.length&&!snapshot.favorites.length)return;
        const hash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(snapshot));
        if(await AsyncStorage.getItem(uploadHashKey(scope))===hash)return;
        await services.client.backupLibrary(snapshot);
        assertCurrent();
        const afterHash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(await scope.library.snapshot()));
        if(afterHash===hash)await AsyncStorage.setItem(uploadHashKey(scope),hash);
      };
      try{
        const results=await Promise.allSettled([
          restoreLibrary(),
          pullCloudProjects(scope,services,assertCurrent),
        ]);
        let failed=results.some(result=>result.status==='rejected');
        if(!failed){
          try{await uploadLibrary();}
          catch{failed=true;}
        }
        if(active&&current.current===scope){
          setCloudDownloadState(failed?'error':'idle');
        }
      }finally{
        syncBusyRef.current=false;setSyncBusy(false);
        if(active){void refreshUploadStatus(scope).catch(()=>{});schedule(60000);}
      }
    };
    void run();
    const subscription=AppState.addEventListener('change',state=>{
      if(state==='active'){if(timer)clearTimeout(timer);timer=undefined;void run();}
    });
    return()=>{active=false;if(timer)clearTimeout(timer);subscription.remove();};
  },[cloud,localStore,cloudAuth,connectionState,refreshUploadStatus]);
  const supportedProjects=async(b:ProjectBridge)=>{
    const items=await b.list();
    // 相机项目如果没有保存过版本就是空壳，列表里不显示。hasRevision 已随列表返回，避免逐个查库。
    return items.filter(item=>item.source!=='camera'||item.hasRevision===true);
  };
  useEffect(()=>{
    if(!cloud||!localStore||connectionState!=='online')return;
    const scope=localStore,services=cloud;
    let active=true;
    const flush=async()=>{
      if(!active||current.current!==scope||syncBusyRef.current)return;
      const pending=await scope.syncQueue.listPending(scope.workspace.workspaceId);
      const targets=new Set(pending.filter(op=>op.kind==='delete').map(op=>op.projectId));
      // 已经上传过云端的项目：本地改动自动补传，不需要用户手动点上传。
      for(const op of pending){
        if(op.kind!=='upsert')continue;
        const project=await scope.projects.get(op.projectId).catch(()=>null);
        if(project?.syncMode==='cloud')targets.add(op.projectId);
      }
      if(!targets.size)return;
      syncBusyRef.current=true;setSyncBusy(true);
      try{
        await services.sync.synchronize(scope.workspace.workspaceId,true,targets);
        if(current.current===scope&&active)setProjects(await supportedProjects(new ProjectBridge(scope)));
      }
      catch{/* Keep the durable queue for the next online attempt. */}
      finally{syncBusyRef.current=false;setSyncBusy(false);void refreshUploadStatus(scope).catch(()=>{});}
    };
    void flush();
    const timer=setInterval(()=>{if(AppState.currentState==='active')void flush();},15000);
    const subscription=AppState.addEventListener('change',state=>{if(state==='active')void flush();});
    return()=>{active=false;clearInterval(timer);subscription.remove();};
  },[cloud,localStore,connectionState,refreshUploadStatus]);
  useEffect(()=>{
    if(!cloud||!localStore||connectionState!=='online')return;
    const scope=localStore,services=cloud;
    let active=true,running=false;
    const flush=async()=>{
      if(!active||running||current.current!==scope)return;
      running=true;
      try{
        await planDeletionWrites.current;
        const raw=await AsyncStorage.getItem(planDeletionKey(scope));
        const queued:string[]=raw?JSON.parse(raw):[];
        for(const id of queued){
          if(!active||current.current!==scope)return;
          await services.client.deleteLibraryItem(id);
          await updatePlanDeletionQueue(scope,items=>items.filter(item=>item!==id));
        }
        const remote=await services.client.listLibraryDeletions();
        if(!active||current.current!==scope)return;
        const groups=new Set((await scope.photoGroups.list()).map(item=>item.id));
        const presets=new Set<string>();
        let cursor:string|undefined;
        do{
          const page=await scope.presets.listMine(scope.workspace.workspaceId,cursor,100);
          for(const item of page.presets)presets.add(item.presetId);
          cursor=page.nextCursor;
        }while(cursor);
        for(const id of remote){
          if(groups.has(id))await scope.photoGroups.remove(id);
          else if(presets.has(id))await scope.presets.remove(id);
        }
        await refreshUploadStatus(scope);
      }catch{/* Keep deletions queued and retry while online. */}
      finally{running=false;}
    };
    void flush();
    const timer=setInterval(()=>{if(AppState.currentState==='active')void flush();},15000);
    const subscription=AppState.addEventListener('change',state=>{if(state==='active')void flush();});
    return()=>{active=false;clearInterval(timer);subscription.remove();};
  },[cloud,localStore,connectionState,refreshUploadStatus]);
  const subjectTemplates=useMemo(()=>personalTemplates.filter(template=>template.kind==='cylinder'),[personalTemplates]);
  const allTemplates=useMemo(()=>[...templates,...personalTemplates],[personalTemplates]);
  const bridge=()=>{if(!current.current)throw new Error('本机资料库尚未就绪。');return new ProjectBridge(current.current);};
  const refreshCloudProjects=async():Promise<number>=>{
    const scope=current.current,services=cloud;
    if(!scope||!services)throw new Error('请先登录云端账号。');
    if(connectionRef.current!=='online')throw new Error('当前无网络，无法刷新云端项目。');
    if(syncBusyRef.current)throw new Error('正在同步，请稍候。');
    syncBusyRef.current=true;setSyncBusy(true);
    try{
      const downloaded=await pullCloudProjects(scope,services,()=>undefined);
      setProjects(await supportedProjects(new ProjectBridge(scope)));
      return downloaded;
    }finally{syncBusyRef.current=false;setSyncBusy(false);void refreshUploadStatus(scope).catch(()=>{});}
  };
  const createProject=async(source:MediaSource,templateId?:string):Promise<string|null>=>{
    if(source!=='camera')return null;
    try{
      const b=bridge();
      const id=await b.createCamera();
      if(templateId&&!templates.some(item=>item.id===templateId)){
        const plan=await b.store.presets.get(templateId).catch(()=>null);
        if(!plan){await b.store.projects.remove(id);throw new Error('实时方案不存在，请重新选择。');}
        const revision=await b.store.presets.getRevision(plan.headPresetRevisionId);
        if(!revision.cylinderTemplate&&!isLiveCameraPlan(revision)){await b.store.projects.remove(id);throw new Error('请选择实时灯光方案。');}
      }
      if(current.current!==b.store)return null;
      setProjects(await supportedProjects(b));
      return id;
    }catch(error){showError(error);return null;}
  };
  const importPhoto=async(uri:string,mimeType?:string,templateId?:string):Promise<string|null>=>{
    try{
      const b=bridge();
      const file=new File(uri);
      if(!file.exists)throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
      if(file.size>64*1024*1024)throw new Error('图片超过 64 MB，请选择较小的图片。');
      const builtin=templateId?templateSnapshot(templateId):null;
      let cylinder=false;
      if(templateId&&!builtin&&!(await b.store.photoGroups.list()).some(g=>g.id===templateId)){
        const preset=await b.store.presets.get(templateId).catch(()=>null);
        cylinder=!!preset&&(await b.store.presets.getRevision(preset.headPresetRevisionId)).cylinderTemplate!==undefined;
        if(!cylinder)throw new Error('该模板尚未提供可直接复用的图片参数，请选择主体布光模板或个人图片灯光组。');
      }
      const id=await b.importImage(uri,mimeType||file.type||'image/jpeg');
      if(builtin)try{await b.store.projects.commitRevision(id,null,builtin);}
      catch(error){await b.store.projects.remove(id);throw error;}
      else if(templateId&&!cylinder)try{await new PhotoPlanService(b.store).apply(id,templateId);}catch(error){await b.store.projects.remove(id);throw error;}
      if(current.current!==b.store)return null;
      setProjects(await supportedProjects(b));
      return id;
    }catch(e){showError(e instanceof Error&&/File unavailable\.?/i.test(e.message)?new Error('所选图片暂时无法读取，请重新选择。'):e);return null;}
  };
  const choosePhoto=async()=>{
    try {
      const result=await ImagePicker.launchImageLibraryAsync({
        mediaTypes:['images'],allowsEditing:false,quality:1,shouldDownloadFromNetwork:true,
        preferredAssetRepresentationMode:ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      if(result.canceled)return null;
      const asset=result.assets[0];
      let readable=new File(asset.uri);
      let extension=asset.mimeType==='image/png'?'.png':'.jpg';
      let mimeType=asset.mimeType||'image/jpeg';
      if(!readable.exists||(mimeType!=='image/png'&&mimeType!=='image/jpeg')){
        const context=ImageManipulator.manipulate(asset.uri);
        const rendered=await context.renderAsync();
        const converted=await rendered.saveAsync({format:SaveFormat.JPEG,compress:0.95});
        readable=new File(converted.uri);extension='.jpg';mimeType='image/jpeg';
      }
      if(!readable.exists)throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
      if(readable.size>64*1024*1024)throw new Error('图片超过 64 MB，请选择较小的图片。');
      const copied=new File(Paths.cache,`lightstudio-quick-${Date.now()}${extension}`);
      await readable.copy(copied);
      return importPhoto(copied.uri,extension==='.png'?'image/png':mimeType);
    }catch(e){
      showError(e instanceof Error&&/File unavailable\.?/i.test(e.message)
        ? new Error('所选图片暂时无法读取，请确认照片已下载到本机后重新选择。') : e);
      return null;
    }
  };
  const updateProject=async(id:string,patch:Partial<LightingProject>)=>{
    try{if(typeof patch.name!=='string'||Object.keys(patch).some(k=>k!=='name'))throw new Error('灯光需要由原生编辑器捕获并保存，不能直接修改项目摘要。');
      await bridge().rename(id,patch.name);}catch(e){showError(e);}
  };
  const makeProjectLocal=async(id:string)=>{
    const scope=current.current; if(!scope)return;
    try{
      await scope.projects.detachFromCloud(id);
      if(cloud&&connectionRef.current!=='offline'){
        try{await cloud.sync.synchronize(scope.workspace.workspaceId,true,new Set([id]));}catch{/* 删除操作留在队列里，下次联网继续 */}
      }
      if(current.current===scope)setProjects(await supportedProjects(new ProjectBridge(scope)));
      void refreshUploadStatus(scope).catch(()=>{});
    }catch(e){showError(e);}
  };
  const deleteProject=async(id:string)=>{
    try{
      const scope=current.current;
      await bridge().remove(id);
      if(scope&&connectionRef.current==='online'&&cloud&&!syncBusyRef.current){
        syncBusyRef.current=true;setSyncBusy(true);
        try{await cloud.sync.synchronize(scope.workspace.workspaceId,true,new Set([id]));}
        finally{syncBusyRef.current=false;setSyncBusy(false);}
      }
    }catch(e){showError(e);}
  };
  const deletePlan=async(id:string)=>{
    const scope=current.current;if(!scope)throw new Error('本机资料库尚未就绪。');
    await updatePlanDeletionQueue(scope,items=>[...new Set([...items,id])]);
    if((await scope.photoGroups.list()).some(plan=>plan.id===id))await scope.photoGroups.remove(id);
    else await scope.presets.remove(id);
    const savedFavorites=await scope.library.favorites();
    if(savedFavorites.includes(id))await scope.library.setFavorites(savedFavorites.filter(item=>item!==id));
    if(connectionRef.current==='online'&&cloud){
      try{await cloud.client.deleteLibraryItem(id);
        await updatePlanDeletionQueue(scope,items=>items.filter(item=>item!==id));
      }catch{/* Retry from the persisted deletion queue. */}
    }
    await refreshUploadStatus(scope);
  };

  const signOut=async()=>{
    await cloudAuth?.signOut();
    setAppleUser(null);setAppleError(null);
  };
  const uploadNow=async(projectIds:string[])=>{
    const scope=current.current,services=cloud;
    if(!scope||!services||cloudAuth?.getSnapshot().state!=='signedIn')throw new Error('请先登录账号。');
    if(connectionRef.current==='offline')throw new Error('当前无网络，项目和方案已保存在本机。联网后再手动上传。');
    if(syncBusyRef.current)throw new Error('正在处理云端资料，请稍候。');
    syncBusyRef.current=true;setSyncBusy(true);setNetworkNotice('syncing');
    try{
      const selected=new Set(projectIds);
      let cursor:string|undefined;
      do{
        const page=await scope.projects.list(scope.workspace.workspaceId,cursor,100);
        for(const project of page.projects)if(project.syncMode==='localOnly'&&selected.has(project.projectId))await scope.projects.updateMetadata(project.projectId,{syncMode:'cloud'});
        cursor=page.nextCursor;
      }while(cursor);
      const result=await services.sync.synchronize(scope.workspace.workspaceId,true,selected);
      await libraryWrites.current;
      const snapshot=await scope.library.snapshot();
      const hash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(snapshot));
      let uploadedLibrary=false;
      if(selected.size===0&&await AsyncStorage.getItem(uploadHashKey(scope))!==hash){
        await services.client.backupLibrary(snapshot);
        if(current.current!==scope)throw new Error('账号已切换，上传结果未写入当前工作区。');
        await AsyncStorage.setItem(uploadHashKey(scope),hash);
        uploadedLibrary=true;
      }
      const remaining=(await scope.syncQueue.listPending(scope.workspace.workspaceId)).filter(op=>selected.has(op.projectId)).length;
      const currentHash=await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,JSON.stringify(await scope.library.snapshot()));
      await refreshUploadStatus(scope);
      if(result.conflicts.length)throw new Error(`有 ${result.conflicts.length} 个项目发生版本冲突。本机内容仍保留，请先处理冲突。`);
      if(remaining)throw new Error(`仍有 ${remaining} 项修改未上传。本机内容已保留，请检查网络后重试。`);
      if(selected.size===0&&currentHash!==hash)throw new Error('上传期间方案又有新修改，本机内容已保留，请再点一次上传。');
      if(current.current!==scope)throw new Error('账号已切换。');
      const timestamp=new Date().toISOString();
      await AsyncStorage.setItem(uploadedAtKey(scope),timestamp);
      setLastUploadAt(timestamp);
      showRecoveredNotice('synced');
      return {projects:result.acknowledgedOpIds.length,plans:uploadedLibrary,remaining:0};
    }catch(error){
      if((connectionRef.current as ConnectionState)==='offline')setNetworkNotice('offline');
      else setNetworkNotice(null);
      throw error;
    }finally{
      syncBusyRef.current=false;setSyncBusy(false);
      void refreshUploadStatus(scope).catch(()=>{});
    }
  };
  const resolveConflict=async(opId:string,resolution:'local'|'remote')=>{
    const scope=current.current,services=cloud;
    if(!scope||!services||cloudAuth?.getSnapshot().state!=='signedIn')throw new Error('请先登录账号。');
    if(connectionRef.current==='offline')throw new Error('请先联网，再处理版本冲突。');
    if(syncBusyRef.current)throw new Error('正在处理云端资料，请稍候。');
    syncBusyRef.current=true;setSyncBusy(true);
    try{
      const conflict=await scope.syncQueue.conflict(opId);
      await services.sync.resolve(conflict,resolution);
      await refreshUploadStatus(scope);
    }finally{syncBusyRef.current=false;setSyncBusy(false);}
  };
  const scopeMatches=localStore ? (appleUser ? localStore.workspace.workspaceId===appleUser.workspaceId : !localStore.workspace.accountUserId) : !!dataError;
  const value:Context={ready:ready&&scopeMatches,authReady,appleUser,appleError,cloudProvider,accessMode,
    connectionState,networkNotice,isOnline:connectionState!=='offline',requireOnline,
    pendingProjectCount,pendingLibrary,lastUploadAt,syncBusy,refreshCloudProjects,
    cloudDownloadState:connectionState==='online'&&accessMode==='email'?cloudDownloadState:'idle',conflicts,
    refreshUploadStatus:async()=>refreshUploadStatus(),uploadNow,resolveConflict,
    projects,favorites,subjectTemplates,
    localStore,dataError,cloudAuth,cloudSession,cloud,accountProfile,refreshAccountProfile,getProject:id=>projects.find(p=>p.id===id),getTemplate:id=>allTemplates.find(p=>p.id===id),
    choosePhoto,createProject,importPhoto,updateProject,deleteProject,deletePlan,makeProjectLocal,duplicateProject:id=>{void bridge().duplicate(id).catch(showError);},
    applyTemplate:async(id,templateId)=>{
      const b=bridge(),builtin=templateSnapshot(templateId);
      if(builtin){
        const project=await b.store.projects.get(id);
        await b.store.projects.commitRevision(id,project.headRevisionId??null,builtin);
        if(current.current===b.store)setProjects(await supportedProjects(b));
        return;
      }
      await new PhotoPlanService(b.store).apply(id,templateId);
    },
    savePlan:async(id,name)=>{await new PhotoPlanService(bridge().store).save(id,name);},toggleFavorite:id=>{
      if(connectionRef.current==='offline')return false;
      const scope=current.current;if(!scope)return false;
      const next=favorites.includes(id)?favorites.filter(v=>v!==id):[...favorites,id];setFavorites(next);
      libraryWrites.current=libraryWrites.current.then(()=>scope.library.setFavorites(next)).catch(showError);
      return true;
    },signOut
  };
  const deletionDeadline=cloudSession?.state==='signedIn'?cloudSession.deleteAfter:undefined;
  async function resolveDeletion(recover:boolean){
    if(!cloudAuth||recoveryBusy)return;
    setRecoveryBusy(true);
    try{if(recover)await cloudAuth.cancelAccountDeletion();else await signOut();}
    catch(error){Alert.alert('操作未完成',error instanceof Error?error.message:'请稍后重试。');}
    finally{setRecoveryBusy(false);}
  }
  return <StudioContext.Provider value={value}>{children}
    <Modal visible={!!deletionDeadline} transparent animationType="fade" onRequestClose={()=>{}}>
      <View style={{flex:1,backgroundColor:'rgba(14,23,18,0.55)',justifyContent:'center',paddingHorizontal:24}}>
        <View style={{backgroundColor:'#FFFFFF',borderRadius:22,padding:24,gap:13}}>
          <Text style={{fontSize:21,fontWeight:'800',color:'#202A24'}}>账号正在注销中</Text>
          <Text style={{fontSize:13,lineHeight:21,color:'#6F7D72'}}>你在 7 天冷静期内重新登录了。预计 {deletionDeadline?new Date(deletionDeadline).toLocaleString('zh-CN'):''} 删除云端账号和数据。是否恢复账号？</Text>
          <Pressable disabled={recoveryBusy} accessibilityRole="button" onPress={()=>{void resolveDeletion(true);}} style={{height:48,borderRadius:13,backgroundColor:'#202A24',alignItems:'center',justifyContent:'center',marginTop:5,opacity:recoveryBusy?0.5:1}}>
            <Text style={{color:'#FFFFFF',fontSize:14,fontWeight:'700'}}>恢复账号</Text>
          </Pressable>
          <Pressable disabled={recoveryBusy} accessibilityRole="button" onPress={()=>{void resolveDeletion(false);}} style={{height:44,alignItems:'center',justifyContent:'center',opacity:recoveryBusy?0.5:1}}>
            <Text style={{color:'#8B958D',fontSize:13,fontWeight:'600'}}>继续注销并退出</Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  </StudioContext.Provider>;
}
export function useStudio(){const v=useContext(StudioContext);if(!v)throw new Error('StudioProvider required');return v;}
