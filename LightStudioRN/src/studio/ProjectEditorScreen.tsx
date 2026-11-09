import {spatialRelight,readNativeArchiveFiles,EditorView,EditorViewModel,ProjectEditorSession,type LightingRevisionDTO} from '@relight/mobile';
import React,{useEffect,useState} from 'react';
import {ActivityIndicator,Pressable,Text,View} from 'react-native';
import {router} from 'expo-router';
import {useStudio} from './store';
import {colors} from './theme';
import {PhotoEditorScreen} from './PhotoEditorScreen';
export function ProjectEditorScreen({id,revisionId}:{id:string;revisionId?:string}){
  const {localStore}=useStudio();
  const [editor,setEditor]=useState<EditorViewModel|null>(null),[uri,setUri]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null),[loading,setLoading]=useState(true);
  const [history,setHistory]=useState<readonly LightingRevisionDTO[]>([]);
  useEffect(()=>{
    let active=true;
    if(!localStore)return;
    void (async()=>{
      try{
        const p=await localStore.projects.get(id);
        if(p.sourceAssetId){const value=await localStore.assets.resolveLocalUri(p.sourceAssetId);if(active)setUri(value);}
        else if(active)setEditor(new EditorViewModel(spatialRelight,new ProjectEditorSession(localStore,id,readNativeArchiveFiles,revisionId)));
      }catch(e){if(active)setError(e instanceof Error?e.message:'打开失败');}
      finally{if(active)setLoading(false);}
    })();
    return()=>{active=false;};
  },[localStore,id,revisionId]);
  useEffect(()=>{
    let active=true;if(!localStore)return;
    const refresh=()=>{void localStore.projects.listRevisions(id).then(p=>{if(active)setHistory(p.items);}).catch(()=>{});};
    refresh();const off=localStore.events.subscribe(refresh);return()=>{active=false;off();};
  },[localStore,id]);
  if(loading)return <ActivityIndicator style={{marginTop:40}}/>;
  if(error)return <Text accessibilityRole="alert" style={{padding:24,color:colors.danger}}>{error}</Text>;
  if(uri&&localStore)return <PhotoEditorScreen id={id} uri={uri} localStore={localStore} history={history} revisionId={revisionId}/>;
  return editor?<EditorView viewModel={editor} onBack={()=>router.back()} onExport={(type)=>router.push({pathname:'/export/[id]',params:{id,type}})} showBackButton templatePanel={<View style={{backgroundColor:colors.white,borderRadius:18,padding:17,gap:10}}>
    <Text style={{color:colors.ink,fontSize:17,fontWeight:'700'}}>历史版本</Text>
    {history.length===0?<Text style={{color:colors.muted,fontSize:13,lineHeight:20}}>保存布光方案后，可在这里查看之前的版本。</Text>:null}
    {history.slice(0,20).map((r,index)=><Pressable key={r.revisionId} onPress={()=>router.setParams({revisionId:r.revisionId})} style={{backgroundColor:colors.paper,borderRadius:11,paddingHorizontal:13,paddingVertical:12}}>
      <Text style={{color:colors.ink,fontWeight:'600'}}>{index===0?'最近保存':`版本 ${history.length-index}`} · {r.lights.length} 盏灯</Text>
      <Text style={{color:colors.muted,fontSize:12,marginTop:3}}>{new Date(r.createdAt).toLocaleString()}</Text>
    </Pressable>)}
  </View>}/>:null;
}
