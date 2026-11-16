import {CloudPanel} from './src/features/cloud/CloudPanel';
import type {AuthSessionDTO} from './src/features/auth/models/contracts';
import type {AccountService} from './src/infrastructure/cloud/AccountService';
import {applicationServices,accountCloudServices} from './src/infrastructure/expo/applicationServices';
import {PresetLibraryView} from './src/features/preset/PresetLibraryView';
import {PresetLibraryViewModel} from './src/features/preset/PresetLibraryViewModel';
import React,{useEffect,useState,useRef} from 'react';
import {Alert,Pressable,ScrollView,StatusBar,StyleSheet,Text,TextInput,View} from 'react-native';
import {SafeAreaProvider,SafeAreaView} from 'react-native-safe-area-context';
import {File} from 'expo-file-system';
import {spatialRelight,readNativeArchiveFiles} from './modules/spatial-relight';
import {EditorView} from './src/features/editor/EditorView';
import {EditorViewModel} from './src/features/editor/EditorViewModel';
import {ProjectListView} from './src/features/project/ProjectListView';
import {ProjectListViewModel} from './src/features/project/ProjectListViewModel';
import {ProjectEditorSession} from './src/infrastructure/native/ProjectEditorSession';
import type {LocalStore} from './src/infrastructure/storage/LocalStore';
import {PhotoDemoEditor} from './src/features/photo/PhotoDemoEditor';

export default function App(){
  const [store,setStore]=useState<LocalStore|null>(null);
  const activeStore=useRef<LocalStore|null>(null);
  const [auth,setAuth]=useState<AccountService|null>(null);
  const [session,setSession]=useState<AuthSessionDTO|null>(null);
  const [cloud,setCloud]=useState<ReturnType<typeof accountCloudServices>|null>(null);
  const [projects,setProjects]=useState(()=>new ProjectListViewModel());
  const [editor,setEditor]=useState<EditorViewModel|null>(null);
  const [presets,setPresets]=useState<PresetLibraryViewModel|null>(null);
  const [name,setName]=useState('新项目');
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [initializing,setInitializing]=useState(true);
  const [attempt,setAttempt]=useState(0);
  useEffect(()=>{
    let active=true,off:(()=>void)|undefined;setInitializing(true);
    const bind=(s:LocalStore)=>{
      activeStore.current=s;setStore(s);setEditor(null);setPhoto(null);
      setProjects(new ProjectListViewModel({projects:s.projects,assets:s.assets,workspaceId:s.workspace.workspaceId,observeChanges:f=>s.events.subscribe(f)}));
      setPresets(new PresetLibraryViewModel(s.presets,s.workspace.workspaceId,f=>s.presetEvents.subscribe(f)));
    };
    void applicationServices().then(root=>{
      if(!active)return;
      setAuth(root.auth);
      if(root.auth){
        const account=root.auth;
        off=account.observeSession(value=>{
          if(!active)return;
          setSession(value);bind(account.store);setCloud(value.state==='signedIn'?accountCloudServices(account):null);
          setInitializing(value.state==='restoring');setError(null);
        });
        void account.restoreSession().catch(e=>{if(active){setInitializing(false);setError(e instanceof Error?e.message:'登录恢复失败。');}});
      }else{bind(root.guest);setInitializing(false);setError(null);}
    }).catch(e=>{if(active){setInitializing(false);setError(e instanceof Error?e.message:'本机资料库初始化失败。');}});
    return()=>{active=false;off?.();};
  },[attempt]);
  async function open(id:string,revisionId?:string){
    if(!store)return;
    const scope=store;
    try{
      const p=await store.projects.get(id);
      if(p.sourceAssetId){
        const uri=await store.assets.resolveLocalUri(p.sourceAssetId);
        if(activeStore.current!==scope)return;setEditor(null);setPhoto({projectId:id,sourceAssetId:p.sourceAssetId,sourceUri:uri,revisionId});
        return;
      }
      if(activeStore.current!==scope)return;setPhoto(null);setEditor(new EditorViewModel(spatialRelight,new ProjectEditorSession(scope,id,readNativeArchiveFiles,revisionId),{technicalDemo:true,reconstruct:true}));
    }catch(e){setError(e instanceof Error?e.message:'项目打开失败。');}
  }
  const [photo,setPhoto]=useState<{projectId:string;sourceAssetId:string;sourceUri:string;revisionId?:string}|null>(null);
  async function create(image=false){
    if(!store||busy||initializing)return;setBusy(true);setError(null);
    try{
      if(image){
        const selected=await File.pickFileAsync({mimeTypes:'image/*'});
        if(selected.canceled)return;
        if(activeStore.current!==store)return;
        const file=selected.result;
        const p=await projects.createFromImage(file.uri,name,file.type||'image/jpeg');
        if(p)await open(p.projectId);
      }else{const p=await projects.create(name);if(p)await open(p.projectId);}
    }catch(e){setError(e instanceof Error?e.message:'创建失败。');}
    finally{setBusy(false);}
  }
  async function importTemplate(){
    if(!presets||busy)return;setBusy(true);setError(null);
    try{
      const selected=await File.pickFileAsync({mimeTypes:'application/json'});if(selected.canceled)return;
      if(activeStore.current!==store)return;
      if(selected.result.size>1024*1024)throw new Error('模板文件超过当前 1 MiB 上限。');
      const document:unknown=JSON.parse(await selected.result.text());
      if(activeStore.current!==store)return;
      await presets.importDocument(document,selected.result.name.replace(/\.json$/i,'').slice(0,120)||'导入的模板');
    }catch(e){setError(e instanceof Error?e.message:'模板导入失败。');}finally{setBusy(false);}
  }
  function publishTemplate(id:string){
    if(!cloud)return;const scope=store;
    Alert.alert('发布到社区','将公开这份灯光模板，不包含原始照片和现场地图。',[{text:'取消',style:'cancel'},{text:'发布',onPress:()=>{
      void cloud.community.publish(id).then(()=>{if(activeStore.current===scope)Alert.alert('已发布','团队成员可以在社区检索并导入。');})
        .catch(e=>{if(activeStore.current===scope)setError(e instanceof Error?e.message:'发布失败。');});
    }}]);
  }
  return <SafeAreaProvider><SafeAreaView style={styles.root} edges={['top','left','right','bottom']}>
    <StatusBar barStyle="light-content"/>
    {photo&&store?<PhotoDemoEditor key={photo.projectId+'-'+(photo.revisionId??'head')} store={store} {...photo} onBack={()=>setPhoto(null)}/>:editor?<EditorView showCalibrationPanel viewModel={editor} onBack={()=>{setEditor(null);}} templatePanel={presets&&<View style={styles.demo}>
        <Text style={styles.description}>{store?.lightTranslation.available?'请先提供当前场景的主体、尺度与地图参考。':'模板库可用；提取与应用功能正在准备中。'}</Text>
        <Pressable accessibilityRole="button" onPress={()=>{void editor.saveAsPreset();}} style={styles.cta}><Text style={styles.ctaText}>将上次保存版本存为模板</Text></Pressable>
        <PresetLibraryView viewModel={presets} onPublish={cloud?publishTemplate:undefined} onApply={id=>{void editor.applyPreset(id);}}/>
      </View>}/>:<ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
      <View style={styles.hero}><Text style={styles.eyebrow}>RELIGHT</Text><Text style={styles.title}>把光放进真实空间。</Text><Text style={styles.description}>创建本机项目，保存与恢复灯光方案。</Text></View>
      {error&&<Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!store&&!initializing&&<Pressable accessibilityRole="button" onPress={()=>setAttempt(x=>x+1)} style={styles.cta}><Text style={styles.ctaText}>重试打开本机资料库</Text></Pressable>}
      {store&&<View style={styles.demo}><TextInput accessibilityLabel="新项目名称" style={styles.input} value={name} onChangeText={setName} maxLength={120}/>
        <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{void create();}} style={styles.cta}><Text style={styles.ctaText}>{busy?'处理中…':'新建 AR 项目'}</Text></Pressable>
        <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{void create(true);}} style={styles.cta}><Text style={styles.ctaText}>选择照片并打开补光</Text></Pressable>
      </View>}
      {store&&<CloudPanel key={store.workspace.workspaceId} auth={auth} session={session} store={store} cloud={cloud}/>}
      <ProjectListView viewModel={projects} onOpen={(id,revision)=>{void open(id,revision);}}/>
      {presets&&<View style={styles.demo}>
        <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{void importTemplate();}} style={styles.cta}><Text style={styles.ctaText}>导入模板文件</Text></Pressable>
        <PresetLibraryView viewModel={presets} onPublish={cloud?publishTemplate:undefined}/>
      </View>}
      <View style={styles.demo}><Text style={styles.demoTitle}>AR 计算管线对比</Text><Text style={styles.description}>比较 TypeGPU、混合与 Core ML 管线；点击放灯，拖动和捏合调整。</Text>
        <Pressable accessibilityRole="button" onPress={()=>setEditor(new EditorViewModel(spatialRelight,undefined,{technicalDemo:true,reconstruct:true}))} style={styles.cta}><Text style={styles.ctaText}>打开计算管线对比　↗</Text></Pressable>
        <Pressable accessibilityRole="button" onPress={()=>setEditor(new EditorViewModel(spatialRelight,undefined,{technicalDemo:true}))} style={styles.cta}><Text style={styles.ctaText}>打开旧版 AR / LiDAR</Text></Pressable>
      </View>
    </ScrollView>}
  </SafeAreaView></SafeAreaProvider>;
}
const styles=StyleSheet.create({root:{flex:1,backgroundColor:'#0D1319'},content:{padding:24,gap:24,maxWidth:760,width:'100%',alignSelf:'center'},hero:{paddingTop:30,gap:16},eyebrow:{color:'#D6F28D',fontSize:13,letterSpacing:4,fontWeight:'700'},title:{color:'#F4F2E9',fontSize:35,fontWeight:'700',lineHeight:46},description:{color:'#A5B3BE',fontSize:15,lineHeight:24},demo:{borderColor:'#3B4C35',borderWidth:1,borderRadius:20,padding:22,gap:14},demoTitle:{color:'#F4F2E9',fontSize:22,fontWeight:'600'},cta:{backgroundColor:'#D6F28D',padding:16,borderRadius:12},ctaText:{color:'#1A2510',textAlign:'center',fontSize:16,fontWeight:'600'},input:{color:'#F4F2E9',borderWidth:1,borderColor:'#52606C',borderRadius:8,padding:12},error:{color:'#FFB0A8',lineHeight:23},image:{width:'100%',height:280}});
