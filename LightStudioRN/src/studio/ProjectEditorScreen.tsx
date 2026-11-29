import {spatialRelight,readNativeArchiveFiles,EditorViewModel,ProjectEditorSession,type LightingRevisionDTO} from '@relight/mobile';
import React,{useCallback,useEffect,useState} from 'react';
import {Text,View} from 'react-native';
import {useFocusEffect} from 'expo-router';
import {useStudio} from './store';
import {colors} from './theme';
import {LightLoading} from './motion';
import {PhotoEditorScreen} from './PhotoEditorScreen';
import {LiveEditorScreen} from './LiveEditorScreen';
export function ProjectEditorScreen({id,revisionId,fresh = false,templateId}:{id:string;revisionId?:string;fresh?:boolean;templateId?:string}){
  const {localStore}=useStudio();
  const [editor,setEditor]=useState<EditorViewModel|null>(null),[uri,setUri]=useState<string|null>(null),[sourceAssetId,setSourceAssetId]=useState<string|null>(null);
  const [error,setError]=useState<string|null>(null),[loading,setLoading]=useState(true);
  const [history,setHistory]=useState<readonly LightingRevisionDTO[]>([]);
  const [openedId,setOpenedId]=useState<string|null>(null);
  const [focused,setFocused]=useState(false);
  useFocusEffect(useCallback(()=>{setFocused(true);return()=>setFocused(false);},[]));
  useEffect(()=>{
    let active=true;
    if(!localStore)return;
    void (async()=>{
      try{
        const p=await localStore.projects.get(id);
        if(p.sourceAssetId){const value=await localStore.assets.resolveLocalUri(p.sourceAssetId);if(active){setEditor(null);setError(null);setUri(value);setSourceAssetId(p.sourceAssetId);setOpenedId(id);}}
        else if(active){setUri(null);setSourceAssetId(null);setError(null);setEditor(new EditorViewModel(spatialRelight,new ProjectEditorSession(localStore,id,readNativeArchiveFiles,revisionId)));setOpenedId(id);}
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
  if(loading||(!error&&openedId!==id))return <View style={{flex:1,justifyContent:'center',backgroundColor:colors.paper}}><LightLoading label="正在打开布光项目…" /></View>;
  if(error)return <Text accessibilityRole="alert" style={{padding:24,color:colors.danger}}>{error}</Text>;
  if(uri&&sourceAssetId&&localStore)return <PhotoEditorScreen key={id+':'+(revisionId??'head')} id={id} uri={uri} sourceAssetId={sourceAssetId} localStore={localStore} revisionId={revisionId} templateId={templateId}/>;
  return editor&&localStore?<LiveEditorScreen id={id} viewModel={editor} active={focused} localStore={localStore} history={history} fresh={fresh} templateId={templateId}/>:null;
}
