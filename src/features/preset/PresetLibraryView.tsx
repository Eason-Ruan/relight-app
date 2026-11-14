import React,{useEffect,useState,useSyncExternalStore} from 'react';
import {Alert,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import type {PresetLibraryViewModel} from './PresetLibraryViewModel';
import type {PresetDTO} from './models/contracts';
function Action({label,onPress}:{label:string;onPress:()=>void}){return <Pressable accessibilityRole="button" style={styles.action} onPress={onPress}><Text style={styles.actionText}>{label}</Text></Pressable>;}
export function PresetLibraryView({viewModel,onApply,onPublish}:{viewModel:PresetLibraryViewModel;onApply?:(revisionId:string)=>void;onPublish?:(revisionId:string)=>void}){
  const state=useSyncExternalStore(viewModel.subscribe,viewModel.getSnapshot,viewModel.getSnapshot);
  useEffect(()=>viewModel.connect(),[viewModel]);
  return <View style={styles.card}><Text style={styles.title}>个人模板</Text><Text style={styles.message} accessibilityRole={state.status==='error'?'alert':undefined}>{state.message}</Text>
    {state.presets.map(p=><PresetRow key={p.presetId} preset={p} vm={viewModel} onApply={onApply} onPublish={onPublish}/>)}
    {state.nextCursor&&<Action label="更多模板" onPress={()=>{void viewModel.loadMore();}}/>}
  </View>;
}
function PresetRow({preset:p,vm,onApply,onPublish}:{preset:PresetDTO;vm:PresetLibraryViewModel;onApply?: (id:string)=>void;onPublish?:(id:string)=>void}){
  const state=useSyncExternalStore(vm.subscribe,vm.getSnapshot,vm.getSnapshot),[name,setName]=useState(p.name);
  useEffect(()=>setName(p.name),[p.name]);
  return <View style={styles.item}>
    <TextInput accessibilityLabel={'模板名称 '+p.name} style={styles.input} value={name} onChangeText={setName} maxLength={120}/>
    <View style={styles.row}>
      <Action label="改名" onPress={()=>{void vm.rename(p.presetId,name);}}/>
      {onPublish&&<Action label="发布当前版本" onPress={()=>onPublish(p.headPresetRevisionId)}/>}
      <Action label="模板版本" onPress={()=>{void vm.loadHistory(p.presetId);}}/>
      {onApply&&<Action label="应用当前版本" onPress={()=>onApply(p.headPresetRevisionId)}/>}
      <Action label="删除模板" onPress={()=>Alert.alert('删除个人模板','已保存项目中的灯光效果和来源版本记录会保留。',[{text:'取消',style:'cancel'},{text:'删除',style:'destructive',onPress:()=>{void vm.remove(p.presetId);}}])}/>
    </View>
    {state.histories[p.presetId]?.map(r=><View style={styles.row} key={r.presetRevisionId}><Text style={styles.message}>{r.createdAt}</Text>{onApply&&<Action label="应用此版本" onPress={()=>onApply(r.presetRevisionId)}/>}</View>)}
    {state.historyCursors[p.presetId]&&<Action label="更多模板版本" onPress={()=>{void vm.loadHistory(p.presetId,true);}}/>}
  </View>;
}
const styles=StyleSheet.create({card:{backgroundColor:'#182027',padding:18,borderRadius:16,gap:12},title:{color:'#F4F2E9',fontSize:20,fontWeight:'600'},message:{color:'#A5B3BE',fontSize:14,lineHeight:22,flexShrink:1},item:{borderTopWidth:1,borderColor:'#36444F',paddingTop:12,gap:10},row:{flexDirection:'row',flexWrap:'wrap',gap:8,alignItems:'center'},input:{color:'#F4F2E9',borderWidth:1,borderColor:'#52606C',padding:10,borderRadius:8},action:{padding:8,borderWidth:1,borderColor:'#52606C',borderRadius:8},actionText:{color:'#D6F28D',fontSize:14}});
