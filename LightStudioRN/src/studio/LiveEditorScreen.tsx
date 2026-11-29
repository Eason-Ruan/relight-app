import {CylinderTemplateWorkbench, type CylinderTemplateOwner} from './CylinderTemplateWorkbench';
import {PreviewControls} from './PreviewControls';
import {Ionicons} from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import {EditorViewModel, SpatialRelightView, LivePlanService, instantiateLivePlan, isLiveCameraPlan, lightAngles, lightQuaternion, type LightKind, type LightingRevisionDTO, type LocalStore, type TemplatePlacement} from '@relight/mobile';
import * as Crypto from 'expo-crypto';
import {Image} from 'expo-image';
import {File} from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import {Stack, router, usePreventRemove} from 'expo-router';
import React, {useCallback, useEffect, useRef, useState, useSyncExternalStore} from 'react';
import {ActivityIndicator, AppState, BackHandler, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import { useLocale } from '@/studio/i18n';
import { templates, templateIntents } from '@/studio/data';
import {runLiveEditorTransition, removeFreshLiveDraft, type LiveEditorIntent, type LiveEditorChoice} from './live-editor-transition';

const ink = '#202A24', paper = '#F4F5EF', muted = '#8B958D', lime = '#DDFB73';
const labels: Record<LightKind, string> = {point:'点光源', area:'面光源', spot:'聚光灯'};
type Panel = 'add' | 'manage' | 'adjust' | 'environment' | 'savePlan' | 'plans' | 'history' | 'switchCamera' | 'exit' | null;

/** Product workbench. The native preview has one owner across tabs, sheets and comparison. */
export function LiveEditorScreen({id, viewModel, localStore, history, active, fresh = false,templateId}: {
  id: string; viewModel: EditorViewModel; localStore: LocalStore; history: readonly LightingRevisionDTO[]; active: boolean; fresh?:boolean;templateId?:string;
}) {
  const state = useSyncExternalStore(viewModel.subscribe, viewModel.getSnapshot, viewModel.getSnapshot);
  const insets = useSafeAreaInsets();
  const { t } = useLocale();
  const [panel, setPanel] = useState<Panel>(null);
  const [templateInteractive,setTemplateInteractive]=useState(false);
  const [templateMode,setTemplateMode] = useState<'save'|'library'|null>(null);
  const [reopenTemplate,setReopenTemplate] = useState<TemplatePlacement|null>(null);
  const templateOwner:CylinderTemplateOwner = {settle:viewModel.captureTemplateDraft,setCylinder:viewModel.setTemplateCylinder,initializeCylinder:viewModel.initializeTemplateCylinder,faceCamera:viewModel.faceTemplateCylinderCamera,setTool:viewModel.setTemplateTool,flushCylinder:viewModel.flushTemplateCylinder,preview:viewModel.previewTemplate,clear:viewModel.clearTemplatePreview,apply:viewModel.applyCylinderTemplate};
  const [initialPresetId,setInitialPresetId] = useState<string>();

  const [fullscreen, setFullscreen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [nameDraft, setName] = useState(t("我的实时灯光方案"));
  const [availablePlans,setAvailablePlans]=useState<{id:string;name:string;lights:number}[]>([]);
  const [plansBusy,setPlansBusy]=useState(false);
  const [applyingPlan,setApplyingPlan]=useState(false);
  const [saveBusy,setSaveBusy]=useState(false);
  const saveInFlight=useRef(false);
  const savedNavigationStarted=useRef(false);
  const savedPlanSignature=useRef<string|null>(null);
  const autoAppliedTemplate=useRef<string|null>(null);
  const [leaving, setLeaving] = useState(false);
  const [transitionBusy, setTransitionBusy] = useState(false);
  const [pendingIntent, setPendingIntent] = useState<LiveEditorIntent | null>(null);
  const transitionInFlight = useRef(false);
  const requestTransitionRef = useRef<(intent:LiveEditorIntent, choice?:LiveEditorChoice) => Promise<void>>(async () => {});
  const [error, setError] = useState('');
  const [captureMode,setCaptureMode]=useState<'photo'|'video'>('photo');
  const [capturing,setCapturing]=useState(false);
  const [recording,setRecording]=useState(false);
  const [recordSeconds,setRecordSeconds]=useState(0);
  const [captureNotice,setCaptureNotice]=useState('');
  const [retryMedia,setRetryMedia]=useState<{uri:string;kind:'photo'|'video'}|null>(null);
  const captureInFlight=useRef(false);
  const recordingRef=useRef(false);
  const recordingStarted=useRef(0);
  const finishVideoRef=useRef<()=>Promise<void>>(async()=>{});
  const [rollHint, setRollHint] = useState<{id: string; value: number} | null>(null);
  const session = state.session;
  const light = state.drafts.find(item => item.lightId === state.selectedLightId);
  const enabledCount = state.drafts.filter(item => item.enabled !== false).length;
  const prefersProject = Boolean(state.savedRevisionId || state.templatePlacements.length);
  const unsavedLights=prefersProject ? state.dirty :
    state.drafts.length>0&&JSON.stringify([state.drafts,state.ambientExposure])!==savedPlanSignature.current;
  const limit = Math.min(8, state.capabilities?.maxLights ?? 8);
  const editable = session?.lifecycle === 'running' && !state.busy && !state.restorationPending && !transitionBusy && !applyingPlan && !saveBusy;
  const openTemplates = useCallback((mode:'save'|'library', placement:TemplatePlacement|null=null, presetId?:string) => {
    if(recordingRef.current||captureInFlight.current||saveInFlight.current)return;
    setReopenTemplate(placement);setInitialPresetId(presetId);setPanel(null);setTemplateMode(mode);
    setComparing(false);viewModel.setPreviewMode('relight');
  },[viewModel]);
  function closeTemplates(){setTemplateMode(null);setReopenTemplate(null);setInitialPresetId(undefined);}
  const readyToSave = editable && session?.tracking==='normal' && state.drafts.length>0 && !recording && !capturing;
  const readyToSaveProject=editable && !recording && !capturing &&
    Boolean(session?.canSave || (state.savedRevisionId && !state.dirty));
  const angles = light ? lightAngles(light.pose.orientationQuat, rollHint?.id === light.lightId ? rollHint.value : 0) : null;
  const base = session?.lights.find(item => item.lightId === light?.lightId)?.basePositionM;
  const height = light?.space === 'arWorld' && base ? Math.max(0, Math.min(3, light.pose.positionM.y - base.y)) : .6;

  useEffect(() => viewModel.connect(), [viewModel]);
  useEffect(() => {
    if(!recording)return;
    const timer=setInterval(()=>setRecordSeconds(Math.floor((Date.now()-recordingStarted.current)/1000)),250);
    return()=>clearInterval(timer);
  },[recording]);
  useEffect(()=>{
    if(!captureNotice||retryMedia)return;
    const timer=setTimeout(()=>setCaptureNotice(''),2800);
    return()=>clearTimeout(timer);
  },[captureNotice,retryMedia]);
  // 退出实时相机若未产生任何版本，丢弃这次新建的空项目（覆盖后台杀 App / 崩溃）。
  const removeFreshDraft = useCallback(() => {
    if (!fresh) return;
    void (async () => {
      try {
        const count = (await localStore.projects.listRevisions(id)).items.length;
        if (count === 0) await localStore.projects.remove(id);
      } catch { /* 已删除或读取失败时忽略 */ }
    })();
  }, [fresh, id, localStore]);
  useEffect(() => () => { removeFreshDraft(); }, [removeFreshDraft]);
  useEffect(() => {
    viewModel.setAppActive(active && AppState.currentState === 'active');
    const subscription = AppState.addEventListener('change', status => {
      if(status !== 'active'&&recordingRef.current){void finishVideoRef.current().finally(()=>viewModel.setAppActive(false));}
      else viewModel.setAppActive(active && status === 'active');
      if (status !== 'active') setComparing(false);
    });
    return () => {subscription.remove(); viewModel.setAppActive(false);};
  }, [viewModel, active]);

  const disablePrevention = usePreventRemove(active && !leaving, () => {void requestTransitionRef.current({kind:'back'});});
  const finishLeaving = useCallback(() => {
    setLeaving(true); disablePrevention();
    if (fresh || !router.canGoBack()) router.replace('/(tabs)');
    else router.back();
  }, [disablePrevention, fresh]);
  const finishSaving = useCallback((name:string,kind:'live'|'liveProject') => {
    if (savedNavigationStarted.current) return;
    savedNavigationStarted.current=true;
    setLeaving(true); disablePrevention();
    router.replace({pathname:'/saved',params:{name,kind}});
  }, [disablePrevention]);
  const executeIntent = useCallback(async (intent:LiveEditorIntent) => {
    if (intent.kind === 'back') {
      await removeFreshLiveDraft({fresh,
        read:() => localStore.projects.get(id),
        hasRevisions:async () => (await localStore.projects.listRevisions(id)).items.length > 0,
        remove:() => localStore.projects.remove(id),
      });
      finishLeaving(); return;
    }
    await viewModel.restoreLatest(intent.revisionId);
    if (viewModel.getSnapshot().error) throw new Error(viewModel.getSnapshot().error!);
    setPanel(null);
  }, [finishLeaving, fresh, id, localStore, viewModel]);

  async function requestTransition(intent:LiveEditorIntent, choice?:LiveEditorChoice) {
    if(recordingRef.current){setCaptureNotice(t("请先停止录像，再离开工作台。"));return;}
    if (transitionInFlight.current || state.busy || applyingPlan || saveBusy || captureInFlight.current) return;
    if(templateMode){
      try{await viewModel.clearTemplatePreview();closeTemplates();}
      catch(cause){setError(cause instanceof Error?cause.message:t("取消模板失败"));}
      return;
    }
    transitionInFlight.current = true; setTransitionBusy(true); setError(''); setComparing(false);
    try {
      const result = await runLiveEditorTransition({
        intent, choice, prepare:viewModel.settleInteractions,
        hasChanges:() => {
          const current=viewModel.getSnapshot();
          if(current.savedRevisionId || current.templatePlacements.length)return current.dirty;
          return current.drafts.length>0 && JSON.stringify([current.drafts,current.ambientExposure])!==savedPlanSignature.current;
        },
        save:() => save(), execute:executeIntent,
      });
      if (result === 'confirm') {setPendingIntent(intent); setPanel('exit');}
      else if (result === 'continue') {setPendingIntent(null); setPanel(null);}
      else if (result === 'complete') setPendingIntent(null);
    } catch (cause) {setError(cause instanceof Error ? cause.message : t("操作失败，请重试"));}
    finally {transitionInFlight.current = false; setTransitionBusy(false);}
  }
  // Keep the hardware handler on the latest draft without rebuilding native listeners per gesture.
  useEffect(() => {requestTransitionRef.current = requestTransition;});
  useEffect(() => {
    if (!active) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {void requestTransitionRef.current({kind:'back'}); return true;});
    return () => back.remove();
  }, [active]);

  async function save(kind: 'live' | 'liveProject' = prefersProject ? 'liveProject' : 'live'): Promise<string | null> {
    if (saveInFlight.current || savedNavigationStarted.current || captureInFlight.current || recordingRef.current) return null;
    setError('');
    const title=kind==='liveProject' && nameDraft===t("我的实时灯光方案") && state.savedRevisionId
      ? state.projectName : nameDraft.trim();
    if(!title){setError(t("请输入方案名称。"));return null;}
    const snapshot=viewModel.getSnapshot();
    if(kind==='live' && (snapshot.session?.lifecycle!=='running'||snapshot.session.tracking!=='normal'||!snapshot.drafts.length)){
      setError(t("请等待相机追踪稳定，并添加至少一盏灯。"));return null;
    }
    saveInFlight.current=true;setSaveBusy(true);
    try {
      if(kind==='liveProject'){
        const revisionId=await viewModel.save();
        if(!revisionId)throw new Error(viewModel.getSnapshot().error??t("保存失败，请重试"));
        const project=await localStore.projects.get(id);
        if(project.name!==title){
          await localStore.projects.updateMetadata(id,{name:title});
          viewModel.projectRenamed(title);
        }
        const current=viewModel.getSnapshot();
        savedPlanSignature.current=JSON.stringify([current.drafts,current.ambientExposure]);
        return revisionId;
      }
      await viewModel.flushDrafts();
      const pose=await viewModel.getLiveCameraPose();
      const current=viewModel.getSnapshot();
      const saved=await new LivePlanService(localStore).save(title,current.drafts,pose,current.ambientExposure);
      savedPlanSignature.current=JSON.stringify([current.drafts,current.ambientExposure]);
      setCaptureNotice(t("灯光方案已保存，可在新场景套用。"));
      return saved.presetRevisionId;
    } catch (cause) {setError(cause instanceof Error ? cause.message : t("保存方案失败，请重试")); return null;}
    finally {saveInFlight.current=false;setSaveBusy(false);}
  }
  async function performCameraSwitch(saveFirst:boolean){
    if(recordingRef.current||captureInFlight.current||templateMode)return;
    if(saveFirst&&unsavedLights&&!(await save()))return;
    setError('');
    try{
      const nextFront=session?.cameraFacing!=='front';
      await viewModel.switchCamera(nextFront);
      savedPlanSignature.current=null;setPanel(null);setCaptureNotice(nextFront?t("已切换到前置相机，请重新放置灯光。"):t("已切换到后置相机，请重新放置灯光。"));
    }catch(cause){setError(cause instanceof Error?cause.message:t("切换摄像头失败，请重试。"));}
  }
  function requestCameraSwitch(){
    if(recordingRef.current||captureInFlight.current||templateMode)return;
    if(session?.cameraFacing!=='front'&&!state.capabilities?.supportsFrontCamera){setCaptureNotice(t("此设备不支持前置相机空间追踪。"));return;}
    if(state.drafts.length){setPanel('switchCamera');return;}
    void performCameraSwitch(false);
  }
  async function loadPlans(){
    setPlansBusy(true);setError('');
    try{const page=await localStore.presets.listMine(localStore.workspace.workspaceId,undefined,100);
      const plans=await Promise.all(page.presets.map(async p=>{const r=await localStore.presets.getRevision(p.headPresetRevisionId);return isLiveCameraPlan(r)?{id:p.presetId,name:p.name,lights:r.lightIntents.length}:null;}));
      setAvailablePlans(plans.filter((p):p is NonNullable<typeof p>=>p!==null));
    }catch(cause){setError(cause instanceof Error?cause.message:t("方案读取失败"));}
    finally{setPlansBusy(false);}
  }
  const applyPlan=useCallback(async(planId:string)=>{
    if(!editable||recordingRef.current||captureInFlight.current||templateMode)return;
    setApplyingPlan(true);setError('');
    try{
      // 内置模板：直接按模板参数生成相对相机的灯位，不依赖用户保存过的方案。
      const builtin=templates.find(item=>item.id===planId);
      const intents=builtin?templateIntents(builtin):null;
      if(builtin&&intents){
        const pose=await viewModel.getLiveCameraPose();
        const plan=instantiateLivePlan({schemaVersion:2,lightIntents:intents},pose,()=>Crypto.randomUUID());
        await viewModel.applyPortablePlan(plan.lights,plan.ambientExposure);
        viewModel.setInteractionMode('light');
        viewModel.setPreviewMode('lightReference');
        const applied=viewModel.getSnapshot();savedPlanSignature.current=JSON.stringify([applied.drafts,applied.ambientExposure]);
        setPanel(null);setCaptureNotice(t("已套用“{name}”。拖动灯位标记调整位置，切回模拟光效查看结果。", { name: builtin.name }));
        return;
      }const preset=await localStore.presets.get(planId);const revision=await localStore.presets.getRevision(preset.headPresetRevisionId);
      if(revision.cylinderTemplate){openTemplates('library',null,preset.presetId);return;}
      const pose=await viewModel.getLiveCameraPose();const plan=instantiateLivePlan(revision,pose,()=>Crypto.randomUUID());
      await viewModel.applyPortablePlan(plan.lights,plan.ambientExposure);
      viewModel.setInteractionMode('light');
      viewModel.setPreviewMode('lightReference');
      const applied=viewModel.getSnapshot();savedPlanSignature.current=JSON.stringify([applied.drafts,applied.ambientExposure]);
      setPanel(null);setCaptureNotice(t("已套用“{name}”。拖动灯位标记调整位置，切回模拟光效查看结果。", { name: preset.name }));
    }catch(cause){setError(cause instanceof Error?cause.message:t("套用方案失败"));}
    finally{setApplyingPlan(false);}
  },[editable,localStore,viewModel,openTemplates,t,templateMode]);
  useEffect(()=>{if(!templateId||autoAppliedTemplate.current===templateId||!active||!editable||capturing||recording||templateMode||session?.tracking!=='normal'||state.phase!=='ready')return;
    autoAppliedTemplate.current=templateId;void applyPlan(templateId);
  },[templateId,active,editable,capturing,recording,templateMode,session?.tracking,state.phase,applyPlan]);
  function closePanel() {if (transitionInFlight.current) return; setPendingIntent(null); setPanel(null); setError('');}
  function place(kind: LightKind) {viewModel.beginPlacement(kind); setPanel(null); viewModel.setPreviewMode('relight');}
  async function saveCapturedMedia(uri:string,kind:'photo'|'video') {
    try {
      const permission=await MediaLibrary.requestPermissionsAsync(true);
      if(permission.status!=='granted')throw new Error(t("请允许打光助手添加到系统相册，然后点击“重新存入相册”。"));
      await MediaLibrary.Asset.create(uri);
      setRetryMedia(null);
      setCaptureNotice(kind==='photo'?t("补光照片已保存到相册"):t("补光视频已保存到相册"));
      try {new File(uri).delete();}catch{/* The temporary file can be cleared by iOS. */}
      return true;
    }catch(cause){setRetryMedia({uri,kind});setCaptureNotice(cause instanceof Error?cause.message:t("保存到相册失败，请重试。"));return false;}
  }
  async function takePhoto() {
    if(captureInFlight.current||recordingRef.current||!editable||templateMode)return;
    captureInFlight.current=true;setCapturing(true);setCaptureNotice('');setError('');
    try {
      await viewModel.flushDrafts();
      const photo=await viewModel.captureRelitPhoto();
      const saved=await saveCapturedMedia(photo.uri,'photo');
      if(saved&&!photo.effectApplied)setCaptureNotice(t("照片已保存；当前画面尚未形成可见补光效果。"));
    }catch(cause){setCaptureNotice(cause instanceof Error?cause.message:t("拍照失败，请重试。"));}
    finally{captureInFlight.current=false;setCapturing(false);}
  }
  async function beginVideo() {
    if(captureInFlight.current||recordingRef.current||!editable||templateMode)return;
    captureInFlight.current=true;setCapturing(true);setCaptureNotice('');setError('');
    try {
      const permission=await MediaLibrary.requestPermissionsAsync(true);
      if(permission.status!=='granted')throw new Error(t("请允许打光助手添加视频到系统相册。"));
      await viewModel.startRelitVideo();
      recordingRef.current=true;recordingStarted.current=Date.now();setRecordSeconds(0);setRecording(true);
    }catch(cause){setCaptureNotice(cause instanceof Error?cause.message:t("无法开始录像。"));}
    finally{captureInFlight.current=false;setCapturing(false);}
  }
  async function finishVideo() {
    if(captureInFlight.current||!recordingRef.current)return;
    captureInFlight.current=true;setCapturing(true);
    recordingRef.current=false;setRecording(false);
    try {const video=await viewModel.stopRelitVideo();await saveCapturedMedia(video.uri,'video');}
    catch(cause){setCaptureNotice(cause instanceof Error?cause.message:t("视频保存失败，请重试。"));}
    finally{captureInFlight.current=false;setCapturing(false);}
  }
  useEffect(()=>{finishVideoRef.current=finishVideo;});
  const captureReady=editable&&!templateMode&&session?.tracking==='normal'&&!panel&&active&&state.phase!=='error';
  const recordingTime=`${Math.floor(recordSeconds/60).toString().padStart(2,'0')}:${(recordSeconds%60).toString().padStart(2,'0')}`;
  const displayedName = nameDraft.trim() || t("未命名方案");
  const previewMode = comparing && active ? 'camera' : state.renderMode;
  function previewStatus() {
    if (state.phase === 'unsupported') return t("此设备暂不支持实时布光");
    if (state.phase === 'error') return t("相机暂未就绪");
    if (state.restorationPending || session?.tracking === 'relocalizing') return t("对准原场景，正在恢复灯位…");
    if (session?.tracking === 'limited') return t("追踪受限，请缓慢移动手机并对准有纹理的物体");
    if (session?.tracking !== 'normal') return t("正在准备空间追踪，请缓慢移动手机…");
    if (state.placement) return t("轻点画面放置{kind}", { kind: t(labels[state.placement.kind]) });
    if (state.interactionMode === 'aim') return t("轻点想要照亮的位置");
    if (!state.drafts.length) return t("轻点画面，在前方 1 米处放置第一盏灯");
    if (previewMode === 'relight' && session.depthStatus !== 'available') return t("灯已放置，正在准备补光…");
    return null;
  }
  const status = previewStatus();
  function saveStatus() {
    if (state.phase === 'unsupported') return t("此设备不支持实时布光。");
    if (state.phase === 'error') return state.error || t("相机会话中断，请重新打开相机。");
    if (state.restorationPending || session?.tracking === 'relocalizing') return t("正在恢复相机追踪，请缓慢移动手机。");
    if (!session || session.lifecycle !== 'running') return t("等待相机会话启动。");
    if (prefersProject && !readyToSaveProject) return t("空间地图暂时无法保存。请对准有纹理的固定物体，缓慢横移手机，再试一次。");
    if (prefersProject) return t("灯光、环境亮度和场景位置会保存到本机项目。");
    if (!state.drafts.length) return t("添加至少一盏灯后即可保存方案。");
    if (session.tracking === 'normal') return t("将保存相对相机的灯位和参数，下次可在新场景套用。");
    return t("正在建立空间追踪，请对准有纹理的固定物体，缓慢移动手机。");
  }
  const sheetTitle: Record<Exclude<Panel, null>, string> = {add:t("添加灯光"), manage:t("灯光管理"), adjust:light ? labels[light.kind ?? 'point'] : t("灯光参数"), environment:t("环境亮度"), savePlan:t(prefersProject?"保存项目":"保存灯光方案"), plans:t("套用灯光方案"), history:t("历史版本"), switchCamera:t("翻转摄像头"), exit:t("离开实时布光？")};

  return <View style={{flex:1, backgroundColor:paper, paddingTop:fullscreen ? 0 : insets.top}}>
    <Stack.Screen options={{headerShown:false, gestureEnabled:false}} />
    {!fullscreen && !templateMode ? <>
      <View style={styles.header}>
        <Pressable accessibilityLabel={t("返回")} onPress={() => {void requestTransition({kind:'back'});}} style={styles.iconButton}><WorkbenchIcon name="back" /></Pressable>
        <View style={{flex:1}}><Text style={styles.title}>{t("实时布光")}</Text><Text numberOfLines={1} style={styles.subtitle}>{session?.cameraFacing==='front'?t("前置"):t("后置")}{t("相机 · 拍摄存相册 · 灯位存方案")}</Text></View>
        <Pressable accessibilityRole="button" disabled={!editable || recording || capturing} onPress={() => {setError(''); if(state.savedRevisionId)setName(state.projectName); setPanel('savePlan');}} style={[styles.pill,{backgroundColor:ink,opacity:editable&&!recording&&!capturing?1:.45}]}><Text style={[styles.small,{color:'#FFF'}]}>{t(prefersProject?"保存项目":"保存方案")}</Text></Pressable>
      </View>
      <View style={styles.tabs}>{([['relight',t("模拟光效")],['camera',t("原片")],['lightReference',t("灯位参考")]] as const).map(([mode, label]) => <Pressable accessibilityRole="tab" accessibilityState={{selected:state.renderMode === mode}} key={mode} onPress={() => {viewModel.setPreviewMode(mode); setComparing(false);}} style={[styles.tab, state.renderMode === mode && {backgroundColor:'#FFF'}]}><Text style={{color:state.renderMode === mode ? ink : muted, fontSize:12}}>{label}</Text></Pressable>)}</View>
    </> : null}
    <View style={{flex:1, marginHorizontal:fullscreen ? 0 : 16, borderRadius:fullscreen ? 0 : 24, overflow:'hidden', backgroundColor:'#252C26'}}>
      {session ? <SpatialRelightView testID="live-relight-preview" sessionId={session.sessionId} renderMode={previewMode} relightLook="classic"
        interactionMode={templateMode ? templateInteractive?'template':'none' : editable && !comparing && previewMode !== 'camera' && !panel ? state.placement || !state.drafts.length ? 'place' : state.interactionMode : 'none'}
        activeLightId={state.placement?.lightId ?? state.selectedLightId} placementKind={state.placement?.kind ?? (!state.drafts.length ? 'point' : undefined)}
        onSelectLight={event => {viewModel.selectLight(event.nativeEvent.lightId); viewModel.setInteractionMode('light');}} onAimComplete={() => viewModel.setInteractionMode('light')}
        onPreviewReady={event => viewModel.previewReady(event.nativeEvent.sessionId, event.nativeEvent.viewportRevision)} onViewError={event => viewModel.viewError(event.nativeEvent)} style={StyleSheet.absoluteFill} /> : <View style={{flex:1, alignItems:'center', justifyContent:'center'}}><ActivityIndicator color={lime} /></View>}
      {!templateMode?<PreviewControls fullscreen={fullscreen}>
        {status ? <View pointerEvents="none" style={{position:'absolute', left:16, right:62, top:16}}><Text style={styles.previewStatus}>{status}</Text></View> : null}
        <View style={{position:'absolute', right:12, top:12, gap:10}}>
          <Pressable hitSlop={3} accessibilityRole="button" accessibilityLabel={fullscreen ? t("退出全屏") : t("全屏预览")} onPress={() => setFullscreen(value => !value)} style={styles.rail}><WorkbenchIcon name="fullscreen" /></Pressable>
          <Pressable hitSlop={3} accessibilityRole="button" accessibilityLabel={session?.cameraFacing==='front'?t("切换后置摄像头"):t("切换前置摄像头")} disabled={!editable||recording||capturing} onPress={requestCameraSwitch} style={[styles.rail,{opacity:editable&&!recording&&!capturing?1:.45}]}><Ionicons name="camera-reverse-outline" size={23} color={ink}/></Pressable>
          <Pressable hitSlop={3} accessibilityRole="button" accessibilityLabel={t("套用灯光方案")} onPress={() => {setPanel('plans');void loadPlans();}} style={styles.rail}><WorkbenchIcon name="folder" /></Pressable>
          <Pressable hitSlop={3} accessibilityRole="button" accessibilityLabel={state.showBulbs ? t("隐藏灯体") : t("显示灯体")} disabled={!editable} onPress={() => {void viewModel.toggleBulbs();}} style={styles.rail}><WorkbenchIcon name="eye" /></Pressable>
        </View>
        {state.placement || state.interactionMode === 'aim' ? <Pressable onPress={() => {viewModel.cancelPlacement(); viewModel.setInteractionMode('light');}} style={{position:'absolute', bottom:160, alignSelf:'center', backgroundColor:paper, padding:12, borderRadius:24}}><Text style={styles.small}>{t("取消")}{state.placement ? t("放置") : t("瞄准")}</Text></Pressable> : null}
        <View style={[styles.captureDock,{bottom:fullscreen?Math.max(insets.bottom,14):14}]}>
          <View style={styles.captureModes}>
            {(['photo','video'] as const).map(mode=><Pressable key={mode} accessibilityRole="button" accessibilityLabel={mode==='photo'?t("切换拍照"):t("切换录像")} disabled={recording||capturing} onPress={()=>{setCaptureMode(mode);setCaptureNotice('');}} style={[styles.captureMode,mode===captureMode&&styles.captureModeActive]}><Text style={{color:mode===captureMode?ink:'#E5EBE6',fontSize:11,fontWeight:'700'}}>{mode==='photo'?t("拍照"):t("录像")}</Text></Pressable>)}
          </View>
          <Pressable accessibilityRole="button" accessibilityLabel={recording?t("停止录像"):captureMode==='photo'?t("拍摄补光照片"):t("开始录制补光视频")} disabled={capturing||(!recording&&!captureReady)} onPress={()=>{void(recording?finishVideo():captureMode==='photo'?takePhoto():beginVideo());}} style={[styles.shutter,{opacity:capturing||(!recording&&!captureReady)?.45:1}]}><View style={[styles.shutterInner,recording&&styles.shutterStop,captureMode==='video'&&!recording&&{backgroundColor:'#E64640'}]} /></Pressable>
          {recording?<Text style={styles.recordTime}>● {recordingTime}</Text>:capturing?<Text style={styles.recordTime}>{t("处理中…")}</Text>:captureMode==='video'?<Text style={styles.recordTime}>{t("无声 MP4")}</Text>:null}
        </View>
        {captureNotice ? <View style={{position:'absolute',bottom:160,left:12,right:12,backgroundColor:'#202A24D9',padding:12,borderRadius:13}}><Text accessibilityRole="alert" style={{color:'#FFF',fontSize:12}}>{captureNotice}</Text>{retryMedia?<Pressable accessibilityRole="button" onPress={()=>{void saveCapturedMedia(retryMedia.uri,retryMedia.kind);}}><Text style={{color:lime,fontSize:12,marginTop:7,fontWeight:'700'}}>{t("重新存入相册")}</Text></Pressable>:null}</View>:null}
        {state.error || error ? <View style={{position:'absolute', bottom:160, left:12, right:12, backgroundColor:'#FBECE7', padding:12, borderRadius:13}}><Text accessibilityRole="alert" style={{color:'#A34534', fontSize:12}}>{state.error || error}</Text>{state.phase === 'error' ? <Pressable onPress={() => {void viewModel.restoreLatest();}}><Text style={{color:ink, fontSize:12, marginTop:8}}>{t("重试打开相机")}</Text></Pressable> : null}</View> : null}
      </PreviewControls>:null}
    </View>
    {!fullscreen && !templateMode ? <>
      <Pressable accessibilityRole="button" accessibilityLabel={t("灯光管理")} onPress={() => setPanel('manage')} style={{paddingHorizontal:22, paddingTop:17, flexDirection:'row', alignItems:'center'}}>
        <Text style={{fontSize:15, fontWeight:'700', color:ink, flex:1}}>{t("当前布光")} <Text style={{fontSize:11, fontWeight:'400', color:muted}}>{t("{n} 盏灯 · {m} 盏开启", { n: state.drafts.length, m: enabledCount })}</Text></Text>
        <Text style={{color:muted, fontSize:12}}>{t("管理 ›")}</Text>
      </Pressable>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{flexGrow:0, minHeight:86}} contentContainerStyle={{paddingHorizontal:20, gap:9, paddingVertical:12}}>
        {state.drafts.length ? state.drafts.map((item, index) => <Pressable accessibilityRole="button" accessibilityLabel={t("编辑{kind} {n}", { kind: t(labels[item.kind ?? 'point']), n: index + 1 })} key={item.lightId} onPress={() => {viewModel.selectLight(item.lightId); setPanel('adjust');}} style={[styles.lightChip, item.lightId === state.selectedLightId && {backgroundColor:lime}, item.enabled === false && {opacity:.45}]}><LightIcon kind={item.kind ?? 'point'} /><Text style={styles.small}>{t(labels[item.kind ?? 'point'])} {index + 1}</Text></Pressable>) : <Pressable onPress={() => setPanel('add')} style={[styles.lightChip,{flexDirection:'row', gap:10, width:255, backgroundColor:'#E9EDE2'}]}><WorkbenchIcon name="single" /><Text style={{color:muted, fontSize:12}}>{t("添加灯光，开始你的布光练习")}</Text></Pressable>}
      </ScrollView>
      <View style={{flexDirection:'row', alignItems:'center', paddingHorizontal:24, paddingBottom:Math.max(14,insets.bottom), gap:20}}>
        <Pressable accessibilityLabel={t("调整环境亮度")} onPress={() => setPanel('environment')} style={{flex:1, alignItems:'center', gap:5}}><Ionicons name="sunny-outline" size={22} color={ink} /><Text style={styles.small}>{t("环境亮度")}</Text></Pressable>
        <Pressable accessibilityLabel={t("添加灯光")} disabled={!editable} onPress={() => setPanel('add')} style={{width:58, height:58, borderRadius:29, backgroundColor:ink, alignItems:'center', justifyContent:'center', opacity:editable ? 1 : .4}}><Ionicons name="add" size={27} color={lime} /></Pressable>
        <Pressable accessibilityLabel={t("长按看原片")} onPressIn={() => setComparing(true)} onPressOut={() => setComparing(false)} style={{flex:1, alignItems:'center', gap:5}}><WorkbenchIcon name="eye" /><Text style={styles.small}>{t("长按看原片")}</Text></Pressable>
      </View>
    </> : null}
    {panel ? <View style={styles.overlay}><Pressable accessibilityLabel={t("关闭面板")} style={StyleSheet.absoluteFill} onPress={closePanel} /><View style={[styles.sheet, {paddingBottom:Math.max(insets.bottom,20)}]}>
      <View style={styles.sheetHeader}><Text style={{color:ink, fontWeight:'800', fontSize:20, flex:1}}>{sheetTitle[panel]}</Text><Pressable accessibilityLabel={t("关闭面板")} onPress={closePanel} style={styles.iconButton}><Ionicons name="close" size={20} color={ink} /></Pressable></View>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom:10}}>
        {panel === 'savePlan' || panel === 'exit' ? <Text style={styles.help}>{saveStatus()}</Text> : null}
        {panel === 'add' ? <><Action title={t("套用主体布光模板")} secondary disabled={!editable||capturing||recording} onPress={()=>openTemplates('library')} /><Text style={styles.help}>{t("选好灯型后，轻点画面放在前方 1 米处。")}</Text>{(['point','area','spot'] as const).map(kind => <Action key={kind} title={`＋ ${t(labels[kind])}`} disabled={!editable || enabledCount >= limit} onPress={() => place(kind)} />)}{enabledCount >= limit ? <><Text style={styles.help}>{t("最多同时启用 {limit} 盏灯，请先关闭其他灯光。", { limit })}</Text><Action title={t("管理灯光")} secondary onPress={() => setPanel('manage')} /></> : null}</> : null}
        {panel === 'manage' ? <>{state.drafts.length ? state.drafts.map((item,index) => <View key={item.lightId} style={{flexDirection:'row', alignItems:'center', gap:8, paddingVertical:9}}><LightIcon kind={item.kind ?? 'point'} /><Pressable style={{flex:1}} onPress={() => {viewModel.selectLight(item.lightId); setPanel('adjust');}}><Text style={styles.small}>{t(labels[item.kind ?? 'point'])} {index + 1}{item.lightId === state.selectedLightId ? t(" · 已选中") : ''}</Text></Pressable><Switch accessibilityLabel={t("启用灯光 {n}", { n: index + 1 })} disabled={!editable || (item.enabled === false && enabledCount >= limit)} value={item.enabled !== false} onValueChange={() => viewModel.toggleLight(item.lightId)} trackColor={{true:lime}} /><Pressable accessibilityLabel={t("删除灯光 {n}", { n: index + 1 })} disabled={!editable} onPress={() => viewModel.deleteLight(item.lightId)} style={{padding:10}}><Ionicons name="trash-outline" color="#A35338" size={19} /></Pressable></View>) : <Text style={styles.help}>{t("还没有灯光，轻点画面即可放置第一盏灯。")}</Text>}<Action title={t("添加灯光")} disabled={!editable || enabledCount >= limit} onPress={() => setPanel('add')} /></> : null}
        {panel === 'manage' ? <>
          {history.length ? <Action title={t("查看历史版本")} secondary disabled={!editable||recording||capturing} onPress={()=>setPanel('history')}/> : null}
          <Action title={t("存为主体布光模板")} disabled={!editable||capturing||recording||!state.drafts.length} onPress={()=>openTemplates('save')} />
          {state.templatePlacements.map((placement,index)=><Action key={index} title={t("重新打开模板灯组 {n}",{n:index+1})} secondary disabled={!editable||capturing||recording} onPress={()=>openTemplates('library',placement)}/>)}
        </>:null}
        {panel === 'environment' ? <><Text style={styles.help}>{t("控制画面原有光线的亮度，不添加灯光也可以调整。")}</Text><Control label={t("环境亮度")} value={state.ambientExposure} min={0} max={1.2} unit="" disabled={!editable} onChange={viewModel.setAmbientExposure} onComplete={viewModel.completeAmbientExposure} /><Action title={t("恢复默认")} secondary onPress={viewModel.resetAmbientExposure} disabled={!editable} /></> : null}
        {panel === 'adjust' && light ? <>
          <View style={{flexDirection:'row', gap:8}}><Action title={t("移动灯光")} disabled={!editable} onPress={() => {viewModel.setInteractionMode('light'); closePanel();}} />{light.kind === 'area' || light.kind === 'spot' ? <Action title={t("点选照向位置")} disabled={!editable} secondary onPress={() => {viewModel.setInteractionMode('aim'); closePanel();}} /> : null}</View>
          <Control label={t("相对灯座高度")} value={height} min={0} max={3} unit="m" disabled={!editable} onChange={viewModel.setHeight} onComplete={viewModel.completeHeight} />
          <Control label={t("强度")} value={light.intensityScale} min={0} max={4} unit="×" disabled={!editable} onChange={viewModel.setIntensity} onComplete={viewModel.completeIntensity} />
          {angles && (light.kind === 'area' || light.kind === 'spot') ? <>
            {(['yaw','pitch',...(light.kind === 'area' ? ['roll'] : [])] as ('yaw'|'pitch'|'roll')[]).map(axis => <Control key={axis} label={{yaw:t("水平朝向"),pitch:t("俯仰"),roll:t("面内旋转")}[axis]} value={angles[axis]} min={axis === 'pitch' ? -90 : -180} max={axis === 'pitch' ? 90 : 180} unit="°" disabled={!editable} onChange={value => {const next = {...angles,[axis]:value}; setRollHint({id:light.lightId,value:next.roll}); viewModel.setOrientation(lightQuaternion(next));}} />)}
            {light.kind === 'area' ? <><Control label={t("灯面宽度")} value={light.areaWidth} min={.05} max={2} unit="m" disabled={!editable} onChange={value => viewModel.setShapeValue('areaWidth',value)} /><Control label={t("灯面高度")} value={light.areaHeight} min={.05} max={2} unit="m" disabled={!editable} onChange={value => viewModel.setShapeValue('areaHeight',value)} /></> : <Control label={t("光束全角")} value={light.coneAngleDeg} min={5} max={120} unit="°" disabled={!editable} onChange={value => viewModel.setShapeValue('coneAngleDeg',value)} />}
            <Control label={t("边缘柔和度")} value={light.softness * 100} min={0} max={100} unit="%" disabled={!editable} onChange={value => viewModel.setShapeValue('softness',value / 100)} />
          </> : null}
          <View style={{flexDirection:'row', gap:8}}><Action title={t("RGB 颜色")} secondary={light.colorMode !== 'rgb'} disabled={!editable} onPress={() => viewModel.applyColor()} /><Action title={t("色温")} secondary={light.colorMode !== 'temperature'} disabled={!editable} onPress={() => viewModel.setTemperature(light.colorTemperatureK ?? 5500)} /></View>
          {light.colorMode === 'temperature' ? <Control label={t("色温")} value={light.colorTemperatureK ?? 5500} min={2700} max={8000} unit="K" disabled={!editable} onChange={viewModel.setTemperature} /> : <><View style={{flexDirection:'row', alignItems:'center', gap:10, marginTop:12}}><TextInput accessibilityLabel={t("六位 RGB 颜色")} value={state.colorHex} onChangeText={viewModel.setColorInput} autoCapitalize="characters" maxLength={7} autoCorrect={false} editable={editable} onSubmitEditing={() => viewModel.applyColor()} style={styles.input} /><Action title={t("应用")} disabled={!editable} onPress={() => viewModel.applyColor()} /></View><View style={{flexDirection:'row', gap:12, marginVertical:14}}>{['#FFFFFF','#FFE0B8','#A9CDFF','#FF7D9C'].map(hex => <Pressable accessibilityLabel={t("颜色 {hex}", { hex })} key={hex} disabled={!editable} onPress={() => viewModel.applyColor(hex)} style={{width:35,height:35,borderRadius:18,backgroundColor:hex,borderWidth:1,borderColor:'#D8DFD2'}} />)}</View></>}
          <Action title={t("完成调整")} onPress={closePanel} />
        </> : null}
        {panel === 'plans' ? <><Text style={styles.help}>{t("以当前相机位置还原灯位，换场景后可继续调整。")}</Text>{plansBusy?<ActivityIndicator color={ink}/>:availablePlans.length?availablePlans.map(plan=><Action key={plan.id} title={t("{name} · {n} 盏灯", { name: plan.name, n: plan.lights })} secondary disabled={!editable||applyingPlan} onPress={()=>{void applyPlan(plan.id);}}/>):<Text style={styles.help}>{t("还没有实时灯光方案。")}</Text>}</> : null}
        {panel === 'history' ? <>
          {history.map(revision=><Action key={revision.revisionId}
            title={t("{name} · {n} 盏灯",{name:new Date(revision.createdAt).toLocaleString(),n:revision.lights.length})}
            secondary disabled={!editable || recording || capturing}
            onPress={()=>{void requestTransition({kind:'history',revisionId:revision.revisionId});}}/>)}
        </> : null}
        {panel === 'savePlan' ? <>
          <Text style={styles.help}>{t("{name} · {n} 盏灯",{name:displayedName,n:state.drafts.length})}</Text>
          <TextInput accessibilityLabel={t(prefersProject?"项目名称":"方案名称")} value={nameDraft} onChangeText={setName} style={styles.input}/>
          <Action title={t("保存项目")} secondary={!prefersProject} disabled={!readyToSaveProject}
            onPress={()=>{void save('liveProject').then(revision=>{
              if(revision)finishSaving(viewModel.getSnapshot().projectName || nameDraft.trim(),'liveProject');
            });}}/>
          <Action title={t("保存灯光方案")} secondary={prefersProject} disabled={!readyToSave}
            onPress={()=>{void save('live').then(revision=>{if(revision)finishSaving(nameDraft.trim(),'live');});}}/>
          <Action title={t("导出灯光信息")} secondary disabled={!readyToSaveProject}
            onPress={()=>{void save('liveProject').then(revisionId=>{
              if(!revisionId)return;
              closePanel();
              router.push({pathname:'/export/[id]',params:{id,revisionId,type:'lights'}});
            });}}/>
        </> : null}
        {panel === 'switchCamera' ? <><Text style={styles.help}>{t("切换到")}{session?.cameraFacing==='front'?t("后置"):t("前置")}{t("相机后，当前场景的灯位会清空。已保存的方案仍可在新场景套用。")}</Text>{unsavedLights?<Action title={t(prefersProject?"保存项目并切换":"保存方案并切换")} disabled={prefersProject?!readyToSaveProject:!readyToSave} onPress={()=>{void performCameraSwitch(true);}}/>:null}<Action title={unsavedLights?t("不保存，直接切换"):t("切换摄像头")} secondary={unsavedLights} onPress={()=>{void performCameraSwitch(false);}}/><Action title={t("取消")} secondary onPress={closePanel}/></> : null}
        {panel === 'exit' && pendingIntent ? <><Text style={styles.help}>{t(prefersProject?"当前布光有未保存的更改。":"当前灯光还没有保存为方案。保存后可在新场景套用。")}</Text><Action title={t(prefersProject?"保存项目并离开":"保存方案并离开")} disabled={prefersProject?!readyToSaveProject:!readyToSave} onPress={() => {void requestTransition(pendingIntent, 'save');}} /><Action title={t("继续编辑")} disabled={transitionBusy} secondary onPress={() => {void requestTransition(pendingIntent, 'continue');}} /><Pressable disabled={state.busy || transitionBusy} onPress={() => {void requestTransition(pendingIntent, 'discard');}} style={{alignItems:'center',padding:17}}><Text style={{color:'#A35338',fontSize:13}}>{t("不保存并离开")}</Text></Pressable></> : null}
        {error || state.error ? <Text accessibilityRole="alert" style={{color:'#A34534', fontSize:12, marginTop:12}}>{error || state.error}</Text> : null}
      </ScrollView>
    </View></View> : null}
    {((state.busy || transitionBusy || saveBusy || applyingPlan) && session?.lifecycle === 'running') ? <View style={[styles.overlay,{alignItems:'center',justifyContent:'center'}]}><ActivityIndicator color={lime} /><Text style={{color:'#FFF',padding:12}}>{applyingPlan?t("正在套用方案…"):transitionBusy?t("正在整理当前布光…"):t("正在保存方案…")}</Text></View> : null}
    {templateMode ? <CylinderTemplateWorkbench mode={templateMode} store={localStore} owner={templateOwner} space="arWorld" cylinder={session?.templateCylinder??reopenTemplate?.cylinder} initialPlacement={reopenTemplate??undefined} initialPresetId={initialPresetId} onInteractionEnabledChange={setTemplateInteractive} maxLights={limit} onClose={closeTemplates}/> : null}
  </View>;
}

function Control({label,value,min,max,unit,disabled,onChange,onComplete = onChange}: {label:string;value:number;min:number;max:number;unit:string;disabled?:boolean;onChange(value:number):void;onComplete?(value:number):void}) {
  return <View style={{marginTop:16}}><View style={{flexDirection:'row',justifyContent:'space-between'}}><Text style={{fontSize:13,color:muted}}>{label}</Text><Text style={{color:ink,fontSize:18}}>{unit === 'm' || unit === '×' || !unit ? value.toFixed(2) : Math.round(value)} {unit}</Text></View><Slider accessibilityLabel={label} minimumValue={min} maximumValue={max} value={value} disabled={disabled} onValueChange={onChange} onSlidingComplete={onComplete} minimumTrackTintColor={lime} maximumTrackTintColor="#DFE5D8" thumbTintColor={ink} /></View>;
}
function Action({title,onPress,secondary = false,disabled = false}: {title:string;onPress():void;secondary?:boolean;disabled?:boolean}) {return <Pressable accessibilityRole="button" accessibilityState={{disabled}} disabled={disabled} onPress={onPress} style={{flex:1, minHeight:44, alignItems:'center',justifyContent:'center',backgroundColor:secondary ? '#FFF' : lime,borderRadius:14,padding:12,marginTop:9,opacity:disabled ? .4 : 1}}><Text style={{color:ink,fontSize:13}}>{title}</Text></Pressable>;}
const icons = {
  back:{source:require('../../assets/photo-workbench/back.svg'),width:10,height:18},
  fullscreen:{source:require('../../assets/photo-workbench/fullscreen.svg'),width:20,height:20},
  folder:{source:require('../../assets/photo-workbench/folder.svg'),width:20,height:16},
  eye:{source:require('../../assets/photo-workbench/eye.svg'),width:22,height:14},
  single:{source:require('../../assets/photo-workbench/single.svg'),width:22,height:22},
};
function WorkbenchIcon({name}: {name:keyof typeof icons}) {const icon = icons[name];return <Image source={icon.source} style={{width:icon.width,height:icon.height}} contentFit="contain" />;}
function LightIcon({kind}: {kind:LightKind}) {return <View style={{width:28,height:32,alignItems:'center',justifyContent:'center'}}>{kind === 'area' ? <><Image source={require('../../assets/photo-workbench/area-body.svg')} style={{position:'absolute',top:1,width:24,height:23}} /><Image source={require('../../assets/photo-workbench/area-stem.svg')} style={{position:'absolute',top:24,width:1.6,height:6.6}} /></> : kind === 'spot' ? <><Image source={require('../../assets/photo-workbench/spot-body.svg')} style={{position:'absolute',top:2,width:20,height:16}} /><Image source={require('../../assets/photo-workbench/spot-stem.svg')} style={{position:'absolute',top:18,width:13.6,height:12.6}} /></> : <Image source={require('../../assets/photo-workbench/point.svg')} style={{width:24,height:24}} />}</View>;}
const styles = StyleSheet.create({
  header:{height:60,paddingHorizontal:20,flexDirection:'row',alignItems:'center',gap:9},title:{color:ink,fontSize:18,fontWeight:'800'},subtitle:{color:muted,fontSize:10,marginTop:3},small:{color:ink,fontSize:12},iconButton:{width:36,height:40,borderRadius:15,backgroundColor:'#FFF',alignItems:'center',justifyContent:'center'},pill:{backgroundColor:'#FFF',borderRadius:22,paddingHorizontal:15,paddingVertical:12},tabs:{marginHorizontal:20,marginBottom:12,marginTop:6,height:36,backgroundColor:'#E8EAE5',borderRadius:19,padding:3,flexDirection:'row'},tab:{flex:1,alignItems:'center',justifyContent:'center',borderRadius:16},rail:{width:38,height:38,borderRadius:19,backgroundColor:'#F4F5EFEB',alignItems:'center',justifyContent:'center'},previewStatus:{color:'#FFF',backgroundColor:'#202A2477',padding:9,borderRadius:12,fontSize:11,alignSelf:'flex-start',lineHeight:17},lightChip:{backgroundColor:'#FFF',borderRadius:16,paddingHorizontal:16,paddingVertical:8,alignItems:'center',justifyContent:'center',gap:5,minWidth:94},overlay:{position:'absolute',inset:0,backgroundColor:'#202A2455',justifyContent:'flex-end'},sheet:{maxHeight:'78%',backgroundColor:paper,borderTopLeftRadius:26,borderTopRightRadius:26,padding:22},sheetHeader:{flexDirection:'row',alignItems:'center',gap:10,marginBottom:10},help:{color:muted,fontSize:12,lineHeight:20,marginBottom:10},input:{flex:1,minHeight:44,backgroundColor:'#FFF',borderRadius:12,color:ink,paddingHorizontal:14,paddingVertical:12,fontSize:14},
  captureDock:{position:'absolute',alignSelf:'center',alignItems:'center',gap:6,backgroundColor:'#17211BCC',borderRadius:24,paddingHorizontal:18,paddingVertical:8,minWidth:146},captureModes:{flexDirection:'row',backgroundColor:'#FFFFFF24',borderRadius:13,padding:2},captureMode:{paddingHorizontal:10,paddingVertical:4,borderRadius:11},captureModeActive:{backgroundColor:paper},shutter:{width:58,height:58,borderRadius:29,borderWidth:3,borderColor:'#FFF',alignItems:'center',justifyContent:'center'},shutterInner:{width:44,height:44,borderRadius:22,backgroundColor:'#FFF'},shutterStop:{width:23,height:23,borderRadius:5,backgroundColor:'#E64640'},recordTime:{color:'#FFF',fontSize:11,fontWeight:'700'},
});
