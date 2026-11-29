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
function Action({title,run,disabled=false,primary=false}:{title:string;run:()=>void;disabled?:boolean;primary?:boolean}){
  return <Pressable disabled={disabled} accessibilityRole="button" style={({pressed})=>[primary?styles.primaryAction:styles.action,disabled&&styles.disabled,pressed&&styles.pressed]} onPress={run}>
    <Text style={primary?styles.primaryActionText:styles.actionText}>{title}</Text>
    <Text style={primary?styles.primaryArrow:styles.arrow}>{primary?'→':'›'}</Text>
  </Pressable>;
}
function Section({title,subtitle,children}:{title:string;subtitle?:string;children:React.ReactNode}){
  return <View style={styles.section}><Text style={styles.sectionTitle}>{title}</Text>{subtitle?<Text style={styles.sectionSubtitle}>{subtitle}</Text>:null}<View style={styles.sectionCard}>{children}</View></View>;
}
function Divider(){return <View style={styles.divider}/>;}
export function CloudPanel({auth,session,store,cloud,onSignedOut,automatic=false}:{auth:AccountService|null;session:AuthSessionDTO|null;store:LocalStore;cloud:Services|null;onSignedOut?:()=>void;automatic?:boolean}){
  const [publishable,setPublishable]=useState<readonly PresetDTO[]>([]);
  const [libraryBackups,setLibraryBackups]=useState<LibraryBackupSummary[]>([]);
  const [available,setAvailable]=useState(false),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
  const [guestProjects,setGuestProjects]=useState<readonly ProjectDTO[]>([]);
  const [projects,setProjects]=useState<readonly ProjectDTO[]>([]),[statuses,setStatuses]=useState<Record<string,string>>({});
  const [remote,setRemote]=useState<readonly CloudRecord[]>([]),[query,setQuery]=useState(''),[community,setCommunity]=useState<readonly CommunityPresetDTO[]>([]);
  const [accountEmail,setAccountEmail]=useState(''),[showMore,setShowMore]=useState(false),[canDelete,setCanDelete]=useState(false);
  const [security,setSecurity]=useState<'password'|'passwordCode'|'delete'|'deleteCode'|null>(null);
  const [code,setCode]=useState(''),[newPassword,setNewPassword]=useState(''),[confirmPassword,setConfirmPassword]=useState('');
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
    if(session?.state==='signedIn'&&session.email)setAccountEmail(session.email);
    if(auth&&session?.state==='signedIn')void auth.account().then(identity=>{if(active)setAccountEmail(identity.email??session.email??'');}).catch(()=>{});
    if(auth)void auth.publicClient.configuration().then(config=>{if(active)setCanDelete(!!config.features?.accountDeletion);}).catch(()=>{});
    return()=>{active=false;};
  },[auth,session?.state]);
  async function run(action:()=>Promise<string>){if(busy)return;setBusy(true);setMessage('处理中…');
    try{setMessage(await action());}catch(e){setMessage(e instanceof Error?e.message:'操作失败，请重试。');}finally{setBusy(false);}
  }
  const signedIn=session?.state==='signedIn';
  return <View style={styles.page}>
    <View style={styles.hero}>
      <View style={styles.heroTop}>
        <View style={styles.heroIcon}><Text style={styles.heroIconText}>云</Text></View>
        <View style={styles.heroCopy}><Text style={styles.heroEyebrow}>{signedIn?auth?.provider==='email'?'邮箱账号':'Apple 账号':'账号状态'}</Text>
          <Text style={styles.heroTitle}>{signedIn?session.user.displayName??'已登录':session?.state==='restoring'?'正在恢复账号':'本机使用中'}</Text></View>
        <View style={[styles.statusDot,signedIn?styles.statusOn:styles.statusOff]}/>
      </View>
      <Text style={styles.heroDescription}>{signedIn?(automatic?'项目、方案与收藏会自动保存到账号云端。':accountEmail||'已登录，可管理项目云备份'):'登录后可备份项目，换设备时继续创作。'}</Text>
      {session?.state==='signedOut'&&available&&auth?<Apple.AppleAuthenticationButton buttonType={Apple.AppleAuthenticationButtonType.SIGN_IN}
        buttonStyle={Apple.AppleAuthenticationButtonStyle.BLACK} style={styles.appleButton} onPress={()=>{if(!busy)void run(async()=>{await auth.signIn({provider:'apple'});return '登录成功。';});}}/>:null}
    </View>
    {message?<View style={styles.notice} accessibilityRole="alert"><Text style={styles.noticeText}>{message}</Text></View>:null}
    {!auth?<Text style={styles.emptyPage}>当前使用本机模式，暂未连接云服务。</Text>:null}
    {cloud&&auth&&<>
      {!automatic?<Action title={busy?'同步中…':'立即同步'} primary disabled={busy} run={()=>{void run(async()=>{const r=await cloud.sync.synchronize(store.workspace.workspaceId,true);
        const queue=await store.syncQueue.listPending(store.workspace.workspaceId);return `已同步 ${r.acknowledgedOpIds.length} 项 · 待处理 ${queue.length} 项${queue.some(o=>o.state==='conflict')?'，请处理冲突':''}`;});}}/>
      :null}
      <Section title={automatic?'云端状态':'项目云备份'} subtitle={automatic?'联网时自动上传；离线修改会在恢复网络后补传':'选择项目后，点上方按钮同步'}>
        {projects.length===0?<Text style={styles.emptyCard}>{automatic?'还没有项目。新建项目后会自动保存到云端。':'还没有项目。创建项目后，可在这里开启云备份。'}</Text>:projects.map((p,index)=><React.Fragment key={p.projectId}>
          {index>0?<Divider/>:null}
          <View style={styles.projectRow}><View style={styles.projectIcon}><Text style={styles.projectIconText}>项</Text></View>
            <View style={styles.projectCopy}><Text numberOfLines={1} style={styles.projectName}>{p.name}</Text>
              <Text style={styles.projectStatus}>{p.syncMode==='localOnly'?(automatic?'准备自动上传':'仅保存在本机'):({synced:'已同步',pending:'等待同步',failed:'等待网络后重试',conflict:'需要处理冲突'}[statuses[p.projectId]]??'等待同步')}</Text></View>
            <View style={[styles.projectPill,p.syncMode==='localOnly'&&!automatic?styles.localPill:styles.cloudPill]}><Text style={p.syncMode==='localOnly'&&!automatic?styles.localPillText:styles.cloudPillText}>{p.syncMode==='localOnly'&&!automatic?'本机':'云端'}</Text></View>
          </View>
          {p.syncMode==='localOnly'&&!automatic?<Action title="开启此项目云备份" disabled={busy} run={()=>{void run(async()=>{await store.projects.updateMetadata(p.projectId,{syncMode:'cloud'});return '已加入待同步队列。';});}}/>:null}
          {statuses[p.projectId]==='conflict'&&(['local','remote'] as const).map(choice=><Action key={choice} title={choice==='local'?'保留本机版本':'采用云端版本'} disabled={busy} run={()=>Alert.alert('处理冲突','双方历史均会保留；选定后还需同步确认。',[{text:'取消',style:'cancel'},{text:'确定',onPress:()=>{void run(async()=>{const op=(await store.syncQueue.listPending(store.workspace.workspaceId)).find(o=>o.projectId===p.projectId&&o.state==='conflict');if(!op)throw new Error('冲突状态已变化，请刷新。');await cloud.sync.resolve(await store.syncQueue.conflict(op.opId),choice);return '已处理冲突，等待云端确认。';});}}])}/>)}
        </React.Fragment>)}
        {!automatic?<><Divider/>
        <Action title="查看云端项目" disabled={busy} run={()=>{void run(async()=>{setRemote((await cloud.client.listProjects()).projects);return '已读取云端项目。';});}}/>
        {remote.map(r=><View key={r.document.project.projectId} style={styles.remoteItem}><Text style={styles.projectName}>{r.document.project.name}{r.document.deletedAt?'（已删除）':''}</Text>
          <Action title="下载项目资料" disabled={busy} run={()=>{void run(async()=>{await cloud.sync.pull(r.document.project.projectId);return '资料已下载。';});}}/>
        </View>)}</>:null}
      </Section>
      <Section title="账号安全">
        {auth.provider==='email'?<>
          <Action title="修改密码" disabled={busy} run={()=>{setSecurity(security==='password'||security==='passwordCode'?null:'password');setCode('');setNewPassword('');setConfirmPassword('');setMessage('');}}/>
          <Divider/>
          <Action title={canDelete?'注销账号':'注销账号（待云服务更新）'} disabled={busy||!canDelete} run={()=>{setSecurity(security==='delete'||security==='deleteCode'?null:'delete');setCode('');setMessage('');}}/>
          <Divider/>
        </>:null}
        <Action title="退出登录" disabled={busy} run={()=>Alert.alert('退出登录？','退出后需要重新登录，云端资料不会删除。',[{text:'取消',style:'cancel'},{text:'退出登录',onPress:()=>{void run(async()=>{await auth.signOut();onSignedOut?.();return '已退出登录。';});}}])}/>
        {security?<View style={styles.securityForm}>
          <Text style={styles.securityTitle}>{security==='password'||security==='passwordCode'?'修改密码':'注销账号'}</Text>
          <Text style={styles.securityHint}>{security==='delete'||security==='deleteCode'?'申请注销后会立即退出账号。7 天内重新登录可恢复；到期后云端账号和数据将被删除。':'通过注册邮箱收取验证码，再设置新密码。修改成功后需重新登录。'}</Text>
          {security==='password'?<TextInput accessibilityLabel="注册邮箱" placeholder="注册邮箱" placeholderTextColor="#8B958D" value={accountEmail} onChangeText={setAccountEmail} autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" keyboardType="email-address" style={styles.securityInput}/>:null}
          {security==='delete'?<Text style={styles.securityHint}>验证码会发送至当前登录账号的注册邮箱。</Text>:null}
          {(security==='passwordCode'||security==='deleteCode')?<TextInput accessibilityLabel="邮箱验证码" placeholder="6 位邮箱验证码" placeholderTextColor="#8B958D" value={code} onChangeText={setCode} autoComplete="off" textContentType="none" keyboardType="number-pad" maxLength={6} style={styles.securityInput}/>:null}
          {security==='passwordCode'?<>
            <TextInput accessibilityLabel="新密码" placeholder="新密码：至少 8 位，含字母和数字" placeholderTextColor="#8B958D" value={newPassword} onChangeText={setNewPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" style={styles.securityInput}/>
            <TextInput accessibilityLabel="确认新密码" placeholder="再次输入新密码" placeholderTextColor="#8B958D" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" style={styles.securityInput}/>
          </>:null}
          {security==='password'?<Action title="发送修改密码验证码" disabled={busy} run={()=>{void run(async()=>{if(!/^\S+@\S+\.\S+$/.test(accountEmail.trim()))throw new Error('请输入注册邮箱。');await auth.requestPasswordReset(accountEmail.trim().toLowerCase());setSecurity('passwordCode');return '验证码已发送，请检查邮箱。';});}}/>:null}
          {security==='passwordCode'?<Action title="确认修改密码" disabled={busy} run={()=>{void run(async()=>{if(!/^\d{6}$/.test(code))throw new Error('请输入 6 位验证码。');if(!/^(?=.*[A-Za-z])(?=.*\d).{8,128}$/.test(newPassword))throw new Error('密码需要 8–128 位，并同时包含字母和数字。');if(newPassword!==confirmPassword)throw new Error('两次密码不一致。');await auth.resetPassword(accountEmail.trim().toLowerCase(),code,newPassword);setNewPassword('');setConfirmPassword('');setCode('');await auth.signOut();onSignedOut?.();Alert.alert('密码已修改','请使用新密码重新登录。');return '密码已修改。';});}}/>:null}
          {security==='delete'?<Action title="发送注销验证码" disabled={busy} run={()=>{void run(async()=>{await auth.requestAccountDeletion();setSecurity('deleteCode');return '注销验证码已发送到注册邮箱。';});}}/>:null}
          {security==='deleteCode'?<Action title="确认申请注销" disabled={busy} run={()=>{if(!/^\d{6}$/.test(code)){setMessage('请输入 6 位验证码。');return;}Alert.alert('申请注销账号？','确认后立即退出。7 天内重新登录可选择恢复账号；到期后云端数据会删除。本机项目不会自动删除。',[{text:'取消',style:'cancel'},{text:'申请注销',style:'destructive',onPress:()=>{void run(async()=>{await auth.deleteAccount(code);setCode('');onSignedOut?.();return '已提交注销申请。';});}}]);}}/>:null}
        </View>:null}
      </Section>
      {!automatic?<><Action title={showMore?'收起更多工具':'更多备份与模板工具'} disabled={busy} run={()=>setShowMore(value=>!value)}/>
      {showMore?<>
      <Section title="本机项目导入" subtitle="将游客时期保存的图片项目复制到当前账号">
        <Action title="查看可导入项目" disabled={busy} run={()=>{void run(async()=>{
          const all:ProjectDTO[]=[];let cursor:string|undefined;
          do{const page=await auth.guestStore.projects.list(auth.guestStore.workspace.workspaceId,cursor,100);for(const p of page.projects){
            if(p.sourceAssetId&&(await auth.guestStore.assets.getMetadata(p.sourceAssetId)).kind==='image')all.push(p);
          }cursor=page.nextCursor;}while(cursor);
          setGuestProjects(all);return all.length?`找到 ${all.length} 个可导入项目。原项目仍保留在本机。`:'没有可导入的本机图片项目。';
        });}}/>
        {guestProjects.map(p=><Action key={p.projectId} title={'导入 '+p.name} disabled={busy} run={()=>{void run(async()=>{
          await new PhotoPlanService(auth.guestStore).copySavedImageTo(p.projectId,store);
          setGuestProjects(items=>items.filter(item=>item.projectId!==p.projectId));
          return '已导入账号工作区，可为新项目开启云备份。';
        });}}/>)}
      </Section>
      <Section title="个人资料库" subtitle="收藏、灯光组和空间模板可单独备份">
        <Action title="备份当前资料库" disabled={busy} run={()=>{void run(async()=>{await cloud.client.backupLibrary(await store.library.snapshot());return '资料库已备份至云端。';});}}/>
        <Divider/>
        <Action title="查看历史备份" disabled={busy} run={()=>{void run(async()=>{setLibraryBackups(await cloud.client.listLibrary());return '已读取备份列表。';});}}/>
        {libraryBackups.map(b=><Action key={b.backupId} title={'导入 '+new Date(b.createdAt).toLocaleString()} disabled={busy} run={()=>{void run(async()=>{const s=await cloud.client.readLibrary(b.backupId);const r=await store.library.restore(b.backupId,s);return r.alreadyImported?'此备份已导入，不会重复创建。':'已导入 '+r.imported+' 项并合并收藏。';});}}/>)}
      </Section>
      <Section title="社区模板" subtitle="发布和搜索其他用户分享的空间模板">
        <Action title="发布我的空间模板" disabled={busy} run={()=>{void run(async()=>{
          const items:PresetDTO[]=[];let cursor:string|undefined;
          do{const page=await store.presets.listMine(store.workspace.workspaceId,cursor,100);items.push(...page.presets);cursor=page.nextCursor;}while(cursor);
          setPublishable(items);return items.length?'请选择要发布的空间模板。':'尚无空间模板。图片灯光组可使用个人资料库备份。';
        });}}/>
        {publishable.map(p=><Action key={p.presetId} title={'发布 '+p.name} disabled={busy} run={()=>Alert.alert('发布到社区','此模板的灯光意图将对其他登录用户可见，原图和现场地图不会发布。',[
          {text:'取消',style:'cancel'},{text:'发布',onPress:()=>{void run(async()=>{await cloud.community.publish(p.headPresetRevisionId);return '模板已发布到社区。';});}},
        ])}/>)}
        <Divider/>
        <View style={styles.searchRow}><TextInput accessibilityLabel="搜索社区模板" placeholder="搜索社区模板" placeholderTextColor="#8B958D" style={styles.input} value={query} onChangeText={setQuery} maxLength={120}/>
          <Pressable accessibilityRole="button" disabled={busy} onPress={()=>{void run(async()=>{setCommunity((await cloud.community.browse(query)).presets);return '搜索完成。';});}} style={styles.searchButton}><Text style={styles.searchButtonText}>搜索</Text></Pressable></View>
        {community.map(p=><View key={p.publicationId} style={styles.remoteItem}><Text style={styles.projectName}>{p.name}</Text><Action title="导入个人模板库" disabled={busy} run={()=>{void run(async()=>{await cloud.community.import(p.presetRevisionId,p.name);return '已导入个人模板库。';});}}/></View>)}
      </Section>
      </>:null}</>:null}
    </>}
  </View>;
}
const styles=StyleSheet.create({
  page:{gap:18,paddingBottom:12},
  hero:{backgroundColor:'#FFFFFF',borderRadius:22,padding:20,borderWidth:1,borderColor:'#E3E8DE'},
  heroTop:{flexDirection:'row',alignItems:'center',gap:12},
  heroIcon:{width:46,height:46,borderRadius:15,backgroundColor:'#EAF3DE',alignItems:'center',justifyContent:'center'},
  heroIconText:{fontSize:19,fontWeight:'800',color:'#254C37'},
  heroCopy:{flex:1,gap:2},heroEyebrow:{color:'#8B958D',fontSize:11,fontWeight:'700'},heroTitle:{color:'#202A24',fontSize:20,fontWeight:'800'},
  heroDescription:{color:'#6F7D72',fontSize:12,lineHeight:19,marginTop:14},
  statusDot:{width:9,height:9,borderRadius:5},statusOn:{backgroundColor:'#62A477'},statusOff:{backgroundColor:'#C4C9C0'},
  appleButton:{height:46,width:'100%',marginTop:17},
  primaryAction:{minHeight:52,backgroundColor:'#202A24',borderRadius:15,paddingHorizontal:18,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},
  primaryActionText:{fontSize:15,fontWeight:'700',color:'#FFFFFF'},primaryArrow:{fontSize:22,color:'#DDFB73',lineHeight:26},
  section:{gap:9},sectionTitle:{fontSize:18,fontWeight:'800',color:'#202A24',marginLeft:2},sectionSubtitle:{fontSize:11,color:'#8B958D',marginLeft:2,marginTop:-4},
  sectionCard:{backgroundColor:'#FFFFFF',borderRadius:18,paddingHorizontal:16,overflow:'hidden',borderWidth:1,borderColor:'#E3E8DE'},
  action:{minHeight:49,flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:10,paddingVertical:12},
  actionText:{fontSize:13,color:'#26382B',fontWeight:'600',flex:1},arrow:{fontSize:22,color:'#8B958D',lineHeight:24},
  divider:{height:1,backgroundColor:'#EEF1EB'},
  projectRow:{flexDirection:'row',alignItems:'center',gap:10,paddingVertical:13},
  projectIcon:{width:37,height:37,borderRadius:11,backgroundColor:'#F2F3EE',alignItems:'center',justifyContent:'center'},projectIconText:{fontSize:15,fontWeight:'700',color:'#456653'},
  projectCopy:{flex:1,gap:3},projectName:{color:'#202A24',fontSize:13,fontWeight:'700'},projectStatus:{color:'#8B958D',fontSize:11},
  projectPill:{borderRadius:12,paddingHorizontal:9,paddingVertical:5},localPill:{backgroundColor:'#F4F1E8'},cloudPill:{backgroundColor:'#EDF5E8'},
  localPillText:{color:'#927044',fontSize:10,fontWeight:'700'},cloudPillText:{color:'#477753',fontSize:10,fontWeight:'700'},
  remoteItem:{paddingTop:12,borderTopWidth:1,borderColor:'#EEF1EB'},
  emptyCard:{fontSize:12,color:'#8B958D',lineHeight:19,paddingVertical:17},
  emptyPage:{fontSize:13,color:'#8B958D'},
  notice:{backgroundColor:'#EBF3E7',borderRadius:13,paddingHorizontal:14,paddingVertical:11},noticeText:{color:'#416C50',fontSize:12,lineHeight:19},
  searchRow:{flexDirection:'row',gap:8,alignItems:'center',paddingVertical:13},input:{flex:1,minHeight:41,borderRadius:11,backgroundColor:'#F4F5EF',color:'#202A24',paddingHorizontal:12,fontSize:13},
  searchButton:{backgroundColor:'#202A24',borderRadius:11,minHeight:41,paddingHorizontal:15,justifyContent:'center'},searchButtonText:{color:'#FFFFFF',fontWeight:'700',fontSize:12},
  securityForm:{borderTopWidth:1,borderColor:'#EEF1EB',paddingVertical:15,gap:10},
  securityTitle:{fontSize:15,fontWeight:'700',color:'#202A24'},
  securityHint:{fontSize:12,lineHeight:19,color:'#8B958D'},
  securityInput:{height:45,borderRadius:11,backgroundColor:'#F4F5EF',paddingHorizontal:12,fontSize:13,color:'#202A24'},
  disabled:{opacity:0.48},pressed:{opacity:0.72},
});
