import type {PresetDTO} from '../preset/models/contracts';
import type {LibraryBackupSummary} from './library';
import {PhotoPlanService} from '../../integration/PhotoPlanService';
import React,{useEffect,useState} from 'react';
import {Alert,Pressable,StyleSheet,Text,TextInput,View} from 'react-native';
import * as Apple from 'expo-apple-authentication';
import type {AuthSessionDTO} from '../auth/models/contracts';
import type {ProjectDTO} from '../project/models/contracts';
import type {CommunityPresetDTO} from '../community/models/contracts';
import type {CloudRecord} from './models/contracts';
import type {AccountService} from '../../infrastructure/cloud/AccountService';
import type {LocalStore} from '../../infrastructure/storage/LocalStore';
import type {accountCloudServices} from '../../infrastructure/expo/applicationServices';
type Services=ReturnType<typeof accountCloudServices>;
function Button({title,run,disabled=false}:{title:string;run:()=>void;disabled?:boolean}){
  return <Pressable disabled={disabled} accessibilityRole="button" style={styles.button} onPress={run}><Text style={styles.buttonText}>{title}</Text></Pressable>;
}
export function CloudPanel({auth,session,store,cloud}:{auth:AccountService|null;session:AuthSessionDTO|null;store:LocalStore;cloud:Services|null}){
  const [publishable,setPublishable]=useState<readonly PresetDTO[]>([]);
  const [libraryBackups,setLibraryBackups]=useState<LibraryBackupSummary[]>([]);
  const [available,setAvailable]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [serviceMessage,setServiceMessage]=useState(''),[guestProjects,setGuestProjects]=useState<readonly ProjectDTO[]>([]);
  const [projects,setProjects]=useState<readonly ProjectDTO[]>([]),[statuses,setStatuses]=useState<Record<string,string>>({});
  const [remote,setRemote]=useState<readonly CloudRecord[]>([]),[query,setQuery]=useState(''),[community,setCommunity]=useState<readonly CommunityPresetDTO[]>([]);
  useEffect(()=>{let active=true;void Apple.isAvailableAsync().then(v=>{if(active)setAvailable(v);});return()=>{active=false;};},[]);
  useEffect(()=>{
    let active=true,request=0;
    const refresh=async()=>{const ticket=++request;const data=await store.projects.list(store.workspace.workspaceId);
      const status:Record<string,string>={};for(const p of data.projects){const s=await store.syncQueue.status(p.projectId);status[p.projectId]=s.state;}
      if(active&&ticket===request){setProjects(data.projects);setStatuses(status);}
    };
    void refresh().catch(()=>{});const off=store.events.subscribe(()=>{void refresh().catch(()=>{});});
    return()=>{active=false;request++;off();};
  },[store,message]);
  useEffect(()=>{let active=true;
    if(auth)void auth.publicClient.configuration().then(c=>{if(active)setServiceMessage(c.auth.apple?'云服务已连接。':'云服务已连接；Apple 开发者配置尚未启用，可继续本机使用。');}).catch(()=>{if(active)setServiceMessage('暂时无法连接云服务，本机保存可继续使用。');});
    return()=>{active=false;};
  },[auth]);
  async function run(action:()=>Promise<string>){if(busy)return;setBusy(true);setMessage('处理中…');
    try{setMessage(await action());}catch(e){setMessage(e instanceof Error?e.message:'操作失败，请重试。');}finally{setBusy(false);}
  }
  return <View style={styles.card}>
    <Text style={styles.title}>账号与云备份</Text>
    {!auth?<Text style={styles.text}>当前使用本机模式，尚未连接云服务。</Text>:<>
      <Text style={styles.text}>{session?.state==='signedIn'?'已登录，正在使用独立的账号资料库。':session?.state==='restoring'?'正在恢复登录…':'未登录，资料保存在本机工作区。'}</Text>
      {session?.state==='signedOut'&&available&&<Apple.AppleAuthenticationButton buttonType={Apple.AppleAuthenticationButtonType.SIGN_IN}
        buttonStyle={Apple.AppleAuthenticationButtonStyle.WHITE} style={{height:44,width:'100%'}} onPress={()=>{if(!busy)void run(async()=>{await auth.signIn({provider:'apple'});return '登录成功。';});}}/>}
      {session?.state==='signedIn'&&<Button title="退出账号" disabled={busy} run={()=>{void run(async()=>{await auth.signOut();return '已退出账号。';});}}/>}
      <Text style={styles.text}>{serviceMessage}</Text>
      <Text style={styles.text}>{message}</Text>
      {cloud&&<>
        <Button title="查看可导入的本机图片项目" disabled={busy} run={()=>{void run(async()=>{
          const all:ProjectDTO[]=[];let cursor:string|undefined;
          do{const page=await auth.guestStore.projects.list(auth.guestStore.workspace.workspaceId,cursor,100);for(const p of page.projects){
            if(p.sourceAssetId&&(await auth.guestStore.assets.getMetadata(p.sourceAssetId)).kind==='image')all.push(p);
          }cursor=page.nextCursor;}while(cursor);
          setGuestProjects(all);return '导入会复制原图和最近保存方案，原项目及历史保留在本机工作区。';
        });}}/>
        {guestProjects.map(p=><Button key={p.projectId} title={'导入 '+p.name} disabled={busy} run={()=>{void run(async()=>{
          await new PhotoPlanService(auth.guestStore).copySavedImageTo(p.projectId,store);
          setGuestProjects(items=>items.filter(item=>item.projectId!==p.projectId));
          return '已导入账号工作区；可为新项目启用云备份。';
        });}}/>)}

        <Button title="立即同步 / 重试" disabled={busy} run={()=>{void run(async()=>{const r=await cloud.sync.synchronize(store.workspace.workspaceId,true);
          const pending=await store.syncQueue.listPending(store.workspace.workspaceId);return '云端确认 '+r.acknowledgedOpIds.length+' 项；待处理 '+pending.length+' 项，冲突 '+pending.filter(o=>o.state==='conflict').length+' 项。';});}}/>
        {projects.map(p=><View key={p.projectId} style={styles.item}><Text style={styles.text}>{p.name} · {p.syncMode==='localOnly'?'仅本机':({synced:'云端已确认',pending:'本机已保存，待同步',failed:'同步失败，可重试',conflict:'需要处理冲突'}[statuses[p.projectId]]??'待同步')}</Text>
          {p.syncMode==='localOnly'&&<Button title="启用此项目云备份" disabled={busy} run={()=>{void run(async()=>{await store.projects.updateMetadata(p.projectId,{syncMode:'cloud'});return '已加入待同步队列。';});}}/>}
          {statuses[p.projectId]==='conflict'&&(['local','remote'] as const).map(choice=><Button key={choice} title={choice==='local'?'保留本机效果作为当前版本':'采用云端效果作为当前版本'} disabled={busy} run={()=>Alert.alert('处理冲突','双方历史均会保留；选定后还需同步确认。',[{text:'取消',style:'cancel'},{text:'确定',onPress:()=>{void run(async()=>{const op=(await store.syncQueue.listPending(store.workspace.workspaceId)).find(o=>o.projectId===p.projectId&&o.state==='conflict');if(!op)throw new Error('冲突状态已变化，请刷新。');await cloud.sync.resolve(await store.syncQueue.conflict(op.opId),choice);return '已保留双方历史，解决结果等待云端确认。';});}}])}/>)}
        </View>)}
        <Button title="查看云端项目" disabled={busy} run={()=>{void run(async()=>{setRemote((await cloud.client.listProjects()).projects);return '已读取云端项目。';});}}/>
        {remote.map(r=><View key={r.document.project.projectId} style={styles.item}><Text style={styles.text}>{r.document.project.name}{r.document.deletedAt?'（已删除）':''}</Text>
          <Button title="下载此项目资料" disabled={busy} run={()=>{void run(async()=>{await cloud.sync.pull(r.document.project.projectId);return '资料已下载；当前版本暂未开放 AR 场景跨设备恢复。';});}}/>
        </View>)}
        <Text style={styles.title}>个人资料库备份</Text>
        <Text style={styles.text}>备份收藏、图片灯光组与空间模板历史。导入时创建新副本，保留现有资料。</Text>
        <Button title="备份当前个人资料库" disabled={busy} run={()=>{void run(async()=>{await cloud.client.backupLibrary(await store.library.snapshot());return '资料库快照已由云端确认。';});}}/>
        <Button title="查看资料库备份" disabled={busy} run={()=>{void run(async()=>{setLibraryBackups(await cloud.client.listLibrary());return '已读取备份列表。';});}}/>
        {libraryBackups.map(b=><Button key={b.backupId} title={'导入 '+new Date(b.createdAt).toLocaleString()} disabled={busy} run={()=>{void run(async()=>{const s=await cloud.client.readLibrary(b.backupId);const r=await store.library.restore(b.backupId,s);return r.alreadyImported?'此备份已导入，不会重复创建。':'已导入 '+r.imported+' 项并合并收藏。';});}}/>)}
        <Text style={styles.title}>社区模板</Text>
        <Button title="选择个人空间模板发布" disabled={busy} run={()=>{void run(async()=>{
          const items:PresetDTO[]=[];let cursor:string|undefined;
          do{const page=await store.presets.listMine(store.workspace.workspaceId,cursor,100);items.push(...page.presets);cursor=page.nextCursor;}while(cursor);
          setPublishable(items);return items.length?'请选择要发布的空间模板。':'尚无空间模板。图片灯光组可使用个人资料库备份。';
        });}}/>
        {publishable.map(p=><Button key={p.presetId} title={'发布 '+p.name} disabled={busy} run={()=>Alert.alert('发布到社区','此模板的灯光意图将对其他登录用户可见，原图和现场地图不会发布。',[
          {text:'取消',style:'cancel'},{text:'发布',onPress:()=>{void run(async()=>{await cloud.community.publish(p.headPresetRevisionId);return '模板已发布到社区。';});}},
        ])}/>)}

        <TextInput accessibilityLabel="搜索社区模板" style={styles.input} value={query} onChangeText={setQuery} maxLength={120}/>
        <Button title="搜索模板" disabled={busy} run={()=>{void run(async()=>{setCommunity((await cloud.community.browse(query)).presets);return '搜索完成。';});}}/>
        {community.map(p=><View key={p.publicationId} style={styles.item}><Text style={styles.text}>{p.name}</Text><Button title="导入个人模板库" disabled={busy} run={()=>{void run(async()=>{await cloud.community.import(p.presetRevisionId,p.name);return '已导入个人模板库；应用到项目需要另行选择。';});}}/></View>)}
      </>}
    </>}
  </View>;
}
const styles=StyleSheet.create({card:{padding:18,borderRadius:16,backgroundColor:'#182027',gap:12},title:{color:'#F4F2E9',fontSize:20,fontWeight:'600'},text:{color:'#A5B3BE',fontSize:14,lineHeight:22},button:{padding:12,borderWidth:1,borderColor:'#52606C',borderRadius:8},buttonText:{color:'#D6F28D'},item:{gap:8,borderTopWidth:1,borderColor:'#36444F',paddingTop:10},input:{color:'#F4F2E9',borderWidth:1,borderColor:'#52606C',padding:10,borderRadius:8}});
