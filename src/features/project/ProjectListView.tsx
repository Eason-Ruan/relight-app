import React,{useEffect,useState,useSyncExternalStore} from 'react';
import {Alert,Image,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import type {ProjectListViewModel} from './ProjectListViewModel';
import type {ProjectSummaryDTO} from './models/contracts';
function Action({label,onPress}:{label:string;onPress:()=>void}){
  return <Pressable accessibilityRole="button" onPress={onPress} style={styles.action}><Text style={styles.actionText}>{label}</Text></Pressable>;
}
export function ProjectListView({viewModel,onOpen}:{viewModel:ProjectListViewModel;onOpen?:(id:string,revisionId?:string)=>void}){
  const state=useSyncExternalStore(viewModel.subscribe,viewModel.getSnapshot,viewModel.getSnapshot);
  useEffect(()=>viewModel.connect(),[viewModel]);
  return <View style={styles.card}><Text style={styles.title}>我的项目</Text><Text accessibilityRole={state.status==='error'?'alert':undefined} style={styles.message}>{state.message}</Text>
    {state.projects?.map(p=><ProjectRow key={p.projectId} project={p} viewModel={viewModel} onOpen={onOpen}/>)}
    {state.nextCursor&&<Action label="更多项目" onPress={()=>{void viewModel.loadMore();}}/>}
  </View>;
}
function ProjectRow({project:p,viewModel,onOpen}:{project:ProjectSummaryDTO;viewModel:ProjectListViewModel;onOpen?:(id:string,revisionId?:string)=>void}){
  const state=useSyncExternalStore(viewModel.subscribe,viewModel.getSnapshot,viewModel.getSnapshot);
  const [name,setName]=useState(p.name);
  useEffect(()=>setName(p.name),[p.name]);
  const history=state.histories[p.projectId];
  return <View style={styles.project}>
    <TextInput accessibilityLabel={'项目名称 '+p.name} style={styles.input} value={name} onChangeText={setName} maxLength={120}/>
    <Text style={styles.message}>{p.sourceAssetId?'图片素材项目（已持久保存）':'AR 空间项目'} · {p.headRevisionId?'已有保存版本':'尚未保存灯光'}</Text>
    <View style={styles.row}>
      <Action label="打开" onPress={()=>onOpen?.(p.projectId)}/>
      <Action label="改名" onPress={()=>{void viewModel.rename(p.projectId,name);}}/>
      <Action label="历史版本" onPress={()=>{void viewModel.loadHistory(p.projectId);}}/>
      <Action label="删除" onPress={()=>Alert.alert('删除项目','项目将从列表移除。历史和文件暂时保留。',[{text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:()=>{void viewModel.remove(p.projectId);}}])}/>
    </View>
    {history?.map(r=><View key={r.revisionId} style={styles.row}><Text style={styles.message}>{r.createdAt}</Text><Action label={r.revisionId===p.headRevisionId?'打开当前版本':'恢复此版本'} onPress={()=>onOpen?.(p.projectId,r.revisionId)}/></View>)}
    {history?.length===0&&<Text style={styles.message}>还没有历史版本。</Text>}
    {state.historyCursors[p.projectId]&&<Action label="更多历史版本" onPress={()=>{void viewModel.loadHistory(p.projectId,true);}}/>}
  </View>;
}
const styles=StyleSheet.create({card:{backgroundColor:'#182027',padding:22,borderRadius:20,gap:12},title:{color:'#F4F2E9',fontSize:20,fontWeight:'600'},message:{color:'#A5B3BE',lineHeight:23,fontSize:14,flexShrink:1},project:{paddingVertical:12,gap:10,borderTopWidth:1,borderTopColor:'#36444F'},row:{flexDirection:'row',flexWrap:'wrap',gap:8,alignItems:'center'},input:{color:'#F4F2E9',borderWidth:1,borderColor:'#36444F',borderRadius:8,padding:10,fontSize:16},action:{borderWidth:1,borderColor:'#52606C',borderRadius:8,padding:9},actionText:{color:'#D6F28D',fontSize:14}});
