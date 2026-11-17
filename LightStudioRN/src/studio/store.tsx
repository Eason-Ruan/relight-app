import Constants from 'expo-constants';
import AsyncStorage from '@react-native-async-storage/async-storage';
import React,{createContext,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {Alert} from 'react-native';
import {File} from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import {ProjectBridge,PhotoPlanService,type LocalStore} from '@relight/mobile';
import {applicationServices,accountCloudServices,type AuthSessionDTO,type AccountService} from '@relight/cloud';
import {templates,type LightingProject,type LightingTemplate,type MediaSource} from './data';
import {googleSignOut,restoreGoogleSignIn,type GoogleAccount} from './google-auth';
import type {AppleAccount} from './apple-auth';
const localRoot=applicationServices;
const localEntryKey = 'lightstudio.localEntry';
const rememberLocalEntry = Constants.expoConfig?.ios?.usesAppleSignIn === false;
export type AccessMode='signedOut'|'local'|'guest'|'demo'|'google'|'apple';
type Context={
  ready:boolean;authReady:boolean;appleUser:AppleAccount|null;appleError:string|null;
  googleUser:GoogleAccount|null;demoUser:string|null;guestSession:boolean;accessMode:AccessMode;
  projects:LightingProject[];favorites:string[];personalTemplates:LightingTemplate[];allTemplates:LightingTemplate[];
  localStore:LocalStore|null;dataError:string|null;
  cloudAuth:AccountService|null;cloudSession:AuthSessionDTO|null;cloud:ReturnType<typeof accountCloudServices>|null;
  getProject(id:string):LightingProject|undefined;getTemplate(id:string):LightingTemplate|undefined;
  createProject(source:MediaSource,templateId?:string):Promise<string|null>;
  importPhoto(uri:string,mimeType?:string,templateId?:string):Promise<string|null>;
  updateProject(id:string,patch:Partial<LightingProject>):Promise<void>;
  duplicateProject(id:string):void;deleteProject(id:string):Promise<void>;
  toggleFavorite(id:string):void;applyTemplate(id:string,templateId:string):Promise<void>;savePlan(id:string,name:string):Promise<void>;
  signInWithApple():Promise<void>;signOut():Promise<void>;demoSignIn(name:string):void;setGoogleUser(user:GoogleAccount):void;
  continueAsGuest():void;continueLocally():void;
};
const StudioContext=createContext<Context|null>(null);
const showError=(error:unknown)=>Alert.alert('操作未完成',error instanceof Error?error.message:'请重试。');
export function StudioProvider({children}:{children:React.ReactNode}){
  const [ready,setReady]=useState(false),[authReady,setAuthReady]=useState(false);
  const [appleUser,setAppleUser]=useState<AppleAccount|null>(null),[appleError,setAppleError]=useState<string|null>(null);
  const [googleUser,setGoogleUser]=useState<GoogleAccount|null>(null),[demoUser,setDemoUser]=useState<string|null>(null);
  const [guestSession,setGuest]=useState(false),[localMode,setLocalMode]=useState(false);
  const [localStore,setLocalStore]=useState<LocalStore|null>(null),[dataError,setDataError]=useState<string|null>(null);
  const [projects,setProjects]=useState<LightingProject[]>([]),[personalTemplates,setPersonalTemplates]=useState<LightingTemplate[]>([]);
  const [favorites,setFavorites]=useState<string[]>([]);
  const [cloudAuth,setCloudAuth]=useState<AccountService|null>(null),[cloudSession,setCloudSession]=useState<AuthSessionDTO|null>(null);
  const [cloud,setCloud]=useState<ReturnType<typeof accountCloudServices>|null>(null);
  const current=useRef<LocalStore|null>(null);
  const accessMode:AccessMode=appleUser?'apple':googleUser?'google':demoUser?'demo':guestSession?'guest':localMode?'local':'signedOut';
  useEffect(()=>{
    let active=true;let stop:(()=>void)|undefined;
    void (async()=>{
      const google=await restoreGoogleSignIn().catch(()=>null);
      if(active&&google)setGoogleUser(google);
      if (rememberLocalEntry && !google) {
        const local = await AsyncStorage.getItem(localEntryKey).catch(() => null);
        if (active && local === '1') setLocalMode(true);
      }
      try{
        const root=await localRoot();if(!active)return;
        setCloudAuth(root.auth);
        if(root.auth){
          stop=root.auth.observeSession(session=>{
            if(!active)return;
            current.current=null;setCloudSession(session);
            setAppleUser(session.state==='signedIn'?{user:session.user,workspaceId:session.workspaceId}:null);
            if(session.state==='signedIn'){setGoogleUser(null);setGuest(false);setLocalMode(false);setDemoUser(null);}
          });
          await root.auth.restoreSession();
        }
      }catch(e){if(active)setAppleError(e instanceof Error?e.message:'账号恢复失败，可继续本机使用。');}
      finally{if(active)setAuthReady(true);}
    })();
    return()=>{active=false;stop?.();};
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
      setCloud(signedIn?accountCloudServices(root.auth!):null);
      current.current=scope;setLocalStore(scope);
      const refresh=async()=>{
        const request=++sequence;
        try{
          const items=await new ProjectBridge(scope).list();
          const page=await scope.presets.listMine(scope.workspace.workspaceId,undefined,100);
          const groups=await scope.photoGroups.list();
          const savedFavorites=await scope.library.favorites();
          if(!active||request!==sequence)return;
          setProjects(items);setPersonalTemplates([...page.presets.map(p=>({id:p.presetId,name:p.name,category:'个人',
            tags:['空间模板'],summary:'已保存在本机的空间模板',guide:'应用需要场景参考和转换算法',lightCount:0,style:'soft',isPersonal:true})),
            ...groups.map(g=>({id:g.id,name:g.name,category:'图片布局',tags:['个人图片灯光组'],summary:'按图片相对坐标复用灯位和参数',guide:'选择图片后可继续调整；当前不生成重打光成片',lightCount:g.lights.length,style:'soft',isPersonal:true}))]);
          setFavorites(savedFavorites);setDataError(null);
        }catch(e){if(active)setDataError(e instanceof Error?e.message:'资料库读取失败。');}
        finally{if(active)setReady(true);}
      };
      stop=scope.events.subscribe(()=>{void refresh();});stopPresets=scope.presetEvents.subscribe(()=>{void refresh();});
      void refresh();
      void AsyncStorage.getItem('relight.favorites.'+scope.workspace.workspaceId).then(async raw=>{
        if(!active||!raw)return;const value:unknown=JSON.parse(raw);
        if(Array.isArray(value)&&value.every(v=>typeof v==='string'))await scope.library.setFavorites(value,true);
      }).catch(()=>{});
    }).catch(e=>{if(active){setDataError(String(e));setReady(true);}});
    return()=>{active=false;stop?.();stopPresets?.();};
  },[authReady,appleUser,cloudSession]);
  const allTemplates=useMemo(()=>[...templates,...personalTemplates],[personalTemplates]);
  const bridge=()=>{if(!current.current)throw new Error('本机资料库尚未就绪。');return new ProjectBridge(current.current);};
  const importPhoto=async(uri:string,mimeType?:string,templateId?:string):Promise<string|null>=>{
    if(guestSession){Alert.alert('登录后使用','请先登录或使用本机联调入口，再保存图片项目。');return null;}
    try{
      const b=bridge();
      const file=new File(uri);
      if(!file.exists)throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
      if(file.size>64*1024*1024)throw new Error('图片超过 64 MB，请选择较小的图片。');
      if(templateId&&!(await b.store.photoGroups.list()).some(g=>g.id===templateId))throw new Error('该模板尚未提供可直接复用的图片参数，请选择个人图片灯光组。');
      const id=await b.importImage(uri,mimeType||file.type||'image/jpeg');
      if(templateId)try{await new PhotoPlanService(b.store).apply(id,templateId);}catch(error){await b.store.projects.remove(id);throw error;}
      if(current.current!==b.store)return null;
      setProjects(await b.list());
      return id;
    }catch(e){showError(e instanceof Error&&/File unavailable\.?/i.test(e.message)?new Error('所选图片暂时无法读取，请重新选择。'):e);return null;}
  };
  const createProject=async(source:MediaSource,templateId?:string)=>{
    if(guestSession){Alert.alert('游客预览','请先使用本机联调入口或登录，创建持久项目。');return null;}
    if(templateId&&source!=='photo'){Alert.alert('需要场景转换','个人图片灯光组只能直接用于图片项目。');return null;}
    try {
      const b=bridge();let id:string;
      if(source==='photo'){
        const result=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],allowsEditing:false,quality:1});
        if(result.canceled)return null;
        const asset=result.assets[0];
        return importPhoto(asset.uri,asset.mimeType||'image/jpeg',templateId);
      }else {
        const permission=await ImagePicker.getCameraPermissionsAsync();
        if(!permission.granted)return null;
        id=await b.createCamera();
      }
      if(current.current!==b.store){await b.remove(id);return null;}
      setProjects(await b.list());return id;
    }catch(e){
      showError(source==='photo'&&e instanceof Error&&/File unavailable\.?/i.test(e.message)
        ? new Error('所选图片暂时无法读取，请确认照片已下载到本机后重新选择。') : e);
      return null;
    }
  };
  const updateProject=async(id:string,patch:Partial<LightingProject>)=>{
    try{if(typeof patch.name!=='string'||Object.keys(patch).some(k=>k!=='name'))throw new Error('灯光需要由原生编辑器捕获并保存，不能直接修改项目摘要。');
      await bridge().rename(id,patch.name);}catch(e){showError(e);}
  };
  const deleteProject=async(id:string)=>{try{await bridge().remove(id);}catch(e){showError(e);}};

  const signInWithApple=async()=>{
    const root=await localRoot();if(!root.auth)throw new Error('请配置 EXPO_PUBLIC_API_URL 后重启开发服务。');
    try{setAppleError(null);await root.auth.signIn({provider:'apple'});}
    catch(e){setAppleError(e instanceof Error?e.message:'Apple 登录失败');throw e;}
  };
  const leaveLocalMode = () => {
    setLocalMode(false);
    if (rememberLocalEntry) void AsyncStorage.removeItem(localEntryKey).catch(showError);
  };
  const signOut=async()=>{
    await cloudAuth?.signOut();
    setAppleUser(null);setAppleError(null);
    if(googleUser)await googleSignOut();
    setGoogleUser(null);setDemoUser(null);setGuest(false);leaveLocalMode();
  };
  const continueLocally=()=>{
    setLocalMode(true);setGuest(false);
    if (rememberLocalEntry) void AsyncStorage.setItem(localEntryKey, '1').catch(showError);
  };
  const scopeMatches=localStore ? (appleUser ? localStore.workspace.workspaceId===appleUser.workspaceId : !localStore.workspace.accountUserId) : !!dataError;
  const value:Context={ready:ready&&scopeMatches,authReady,appleUser,appleError,googleUser,demoUser,guestSession,accessMode,
    projects:guestSession?[]:projects,favorites:guestSession?[]:favorites,personalTemplates:guestSession?[]:personalTemplates,
    allTemplates,localStore,dataError,cloudAuth,cloudSession,cloud,getProject:id=>projects.find(p=>p.id===id),getTemplate:id=>allTemplates.find(p=>p.id===id),
    createProject,importPhoto,updateProject,deleteProject,duplicateProject:id=>{void bridge().duplicate(id).catch(showError);},
    applyTemplate:async(id,templateId)=>{await new PhotoPlanService(bridge().store).apply(id,templateId);},
    savePlan:async(id,name)=>{await new PhotoPlanService(bridge().store).save(id,name);},toggleFavorite:id=>{
      if(guestSession)return;const scope=current.current;if(!scope)return;
      const next=favorites.includes(id)?favorites.filter(v=>v!==id):[...favorites,id];setFavorites(next);
      void scope.library.setFavorites(next).catch(showError);
    },signInWithApple,signOut,continueLocally,
    demoSignIn:name=>{setDemoUser(name);setGoogleUser(null);setGuest(false);leaveLocalMode();},
    setGoogleUser:user=>{setGoogleUser(user);setDemoUser(null);setGuest(false);leaveLocalMode();},
    continueAsGuest:()=>{setGuest(true);leaveLocalMode();setDemoUser(null);setGoogleUser(null);}
  };
  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}
export function useStudio(){const v=useContext(StudioContext);if(!v)throw new Error('StudioProvider required');return v;}
