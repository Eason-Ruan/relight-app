import AsyncStorage from '@react-native-async-storage/async-storage';
import React,{createContext,useContext,useEffect,useMemo,useRef,useState} from 'react';
import {Alert} from 'react-native';
import {File} from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import {localServices,ProjectBridge,type LocalStore} from '@relight/mobile';
import {templates,type LightingProject,type LightingTemplate,type MediaSource} from './data';
import {googleSignOut,restoreGoogleSignIn,type GoogleAccount} from './google-auth';
import type {AppleAccount} from './apple-auth';
const localRoot=async()=>({guest:await localServices()});
export type AccessMode='signedOut'|'local'|'guest'|'demo'|'google'|'apple';
type Context={
  ready:boolean;authReady:boolean;appleUser:AppleAccount|null;appleError:string|null;
  googleUser:GoogleAccount|null;demoUser:string|null;guestSession:boolean;accessMode:AccessMode;
  projects:LightingProject[];favorites:string[];personalTemplates:LightingTemplate[];allTemplates:LightingTemplate[];
  localStore:LocalStore|null;dataError:string|null;
  getProject(id:string):LightingProject|undefined;getTemplate(id:string):LightingTemplate|undefined;
  createProject(source:MediaSource,templateId?:string):Promise<string|null>;
  importPhoto(uri:string,mimeType?:string):Promise<string|null>;
  updateProject(id:string,patch:Partial<LightingProject>):Promise<void>;
  duplicateProject(id:string):void;deleteProject(id:string):Promise<void>;
  toggleFavorite(id:string):void;applyTemplate(id:string,templateId:string):void;savePlan(id:string,name:string):void;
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
  const current=useRef<LocalStore|null>(null);
  const accessMode:AccessMode=appleUser?'apple':googleUser?'google':demoUser?'demo':guestSession?'guest':localMode?'local':'signedOut';
  useEffect(()=>{
    let active=true;
    void restoreGoogleSignIn().catch(()=>null).then(user=>{if(active){if(user)setGoogleUser(user);setAuthReady(true);}});
    return()=>{active=false;};
  },[]);
  useEffect(()=>{
    if(!authReady)return;
    let active=true;let stop:(()=>void)|undefined,stopPresets:(()=>void)|undefined;
    let sequence=0;current.current=null;
    void localRoot().then(root=>{
      if(!active)return;
      setReady(false);setProjects([]);setPersonalTemplates([]);setFavorites([]);
      const scope=root.guest;
      current.current=scope;setLocalStore(scope);
      const refresh=async()=>{
        const request=++sequence;
        try{
          const items=await new ProjectBridge(scope).list();
          const page=await scope.presets.listMine(scope.workspace.workspaceId,undefined,100);
          if(!active||request!==sequence)return;
          setProjects(items);setPersonalTemplates(page.presets.map(p=>({id:p.presetId,name:p.name,category:'个人',
            tags:['个人模板'],summary:'已保存在本机的灯光模板',guide:'应用需要场景参考和转换算法',lightCount:0,style:'soft',isPersonal:true})));
          setDataError(null);
        }catch(e){if(active)setDataError(e instanceof Error?e.message:'资料库读取失败。');}
        finally{if(active)setReady(true);}
      };
      stop=scope.events.subscribe(()=>{void refresh();});stopPresets=scope.presetEvents.subscribe(()=>{void refresh();});
      void refresh();
      void AsyncStorage.getItem('relight.favorites.'+scope.workspace.workspaceId).then(raw=>{
        if(active&&raw){const value=JSON.parse(raw);if(Array.isArray(value)&&value.every(v=>typeof v==='string'))setFavorites(value);}
      }).catch(()=>{});
    }).catch(e=>{if(active){setDataError(String(e));setReady(true);}});
    return()=>{active=false;stop?.();stopPresets?.();};
  },[authReady,appleUser]);
  const allTemplates=useMemo(()=>[...templates,...personalTemplates],[personalTemplates]);
  const bridge=()=>{if(!current.current)throw new Error('本机资料库尚未就绪。');return new ProjectBridge(current.current);};
  const importPhoto=async(uri:string,mimeType?:string):Promise<string|null>=>{
    if(guestSession){Alert.alert('登录后使用','请先登录或使用本机联调入口，再保存图片项目。');return null;}
    try{
      const b=bridge();
      const file=new File(uri);
      if(!file.exists)throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
      if(file.size>64*1024*1024)throw new Error('图片超过 64 MB，请选择较小的图片。');
      const id=await b.importImage(uri,mimeType||file.type||'image/jpeg');
      if(current.current!==b.store)return null;
      setProjects(await b.list());
      return id;
    }catch(e){showError(e instanceof Error&&/File unavailable\.?/i.test(e.message)?new Error('所选图片暂时无法读取，请重新选择。'):e);return null;}
  };
  const createProject=async(source:MediaSource,templateId?:string)=>{
    if(guestSession){Alert.alert('游客预览','请先使用本机联调入口或登录，创建持久项目。');return null;}
    if(templateId){Alert.alert('模板待接入','内置模板尚无真实灯光参数；请先直接新建项目。');return null;}
    try {
      const b=bridge();let id:string;
      if(source==='video')throw new Error('当前原生引擎尚不支持视频补光。');
      if(source==='photo'){
        const result=await ImagePicker.launchImageLibraryAsync({mediaTypes:['images'],allowsEditing:false,quality:1});
        if(result.canceled)return null;
        const asset=result.assets[0];
        return importPhoto(asset.uri,asset.mimeType||'image/jpeg');
      }else id=await b.createCamera();
      if(current.current!==b.store)return null;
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
  const unavailable=()=>Alert.alert('功能待接入','需要真实模板参数、场景参考或相应原生能力；本次不生成模拟结果。');
  const signInWithApple=async()=>{throw new Error('当前为本机联调阶段，Apple 云端登录保留待后续接入。请使用本机联调入口。');};
  const signOut=async()=>{
    setAppleUser(null);setAppleError(null);
    if(googleUser)await googleSignOut();
    setGoogleUser(null);setDemoUser(null);setGuest(false);setLocalMode(false);
  };
  const continueLocally=()=>{setLocalMode(true);setGuest(false);};
  const scopeMatches=localStore ? (appleUser ? localStore.workspace.workspaceId===appleUser.workspaceId : !localStore.workspace.accountUserId) : !!dataError;
  const value:Context={ready:ready&&scopeMatches,authReady,appleUser,appleError,googleUser,demoUser,guestSession,accessMode,
    projects:guestSession?[]:projects,favorites:guestSession?[]:favorites,personalTemplates:guestSession?[]:personalTemplates,
    allTemplates,localStore,dataError,getProject:id=>projects.find(p=>p.id===id),getTemplate:id=>allTemplates.find(p=>p.id===id),
    createProject,importPhoto,updateProject,deleteProject,duplicateProject:()=>Alert.alert('复制待接入','AR 地图和版本不能通过复制页面对象生成。'),
    applyTemplate:unavailable,savePlan:unavailable,toggleFavorite:id=>{
      if(guestSession)return;const scope=current.current;if(!scope)return;
      const next=favorites.includes(id)?favorites.filter(v=>v!==id):[...favorites,id];setFavorites(next);
      void AsyncStorage.setItem('relight.favorites.'+scope.workspace.workspaceId,JSON.stringify(next)).catch(showError);
    },signInWithApple,signOut,continueLocally,
    demoSignIn:name=>{setDemoUser(name);setGoogleUser(null);setGuest(false);setLocalMode(false);},
    setGoogleUser:user=>{setGoogleUser(user);setDemoUser(null);setGuest(false);setLocalMode(false);},
    continueAsGuest:()=>{setGuest(true);setLocalMode(false);setDemoUser(null);setGoogleUser(null);}
  };
  return <StudioContext.Provider value={value}>{children}</StudioContext.Provider>;
}
export function useStudio(){const v=useContext(StudioContext);if(!v)throw new Error('StudioProvider required');return v;}
