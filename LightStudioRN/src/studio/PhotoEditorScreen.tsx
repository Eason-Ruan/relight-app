import {CylinderTemplateWorkbench, type CylinderTemplateOwner} from './CylinderTemplateWorkbench';
import {PreviewControls} from './PreviewControls';
import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import {photoLightsFromSnapshot,photoAreaDimensions,photoLightColorHex,PhotoRelightPreview,createPhotoLight,photoLightAngles,photoLightOrientation,PHOTO_DEPTH_MIN,PHOTO_DEPTH_MAX,type PhotoRelightPreviewHandle,type LightingRevisionDTO,type LocalStore,type CylinderReference,type TemplatePlacement,photoLightsFromDrafts,photoNativeDrafts,pruneTemplatePlacements} from '@relight/mobile';
import { Stack, router, useFocusEffect } from 'expo-router';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, BackHandler, Pressable, ScrollView, Switch, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {copyPhotoLights, enabledLightCount, rollbackLightTransaction, trialPhotoGroup, nextPhotoTrialId, resolveCapturedPhotoRevision, photoHeight, photoVFromHeight, type LightTransaction} from './photo-workbench-state';
import { listPhotoLightGroups, savePhotoLightGroup, type PhotoLight, type PhotoLightGroup } from './photo-light-groups';

type RGB = readonly [number, number, number];
type LightKind = 'area' | 'point' | 'spot';
type LightDraft = PhotoLight;
type Panel = 'addChoice' | 'scene' | 'add' | 'presets' | 'adjust' | 'manage' | 'groups' | 'groupDetail' | 'saveGroup' | 'position' | 'color' | 'area' | 'draft' | 'complete' | 'exit' | null;
type ViewMode = 'camera' | 'relight' | 'lightReference';

const ink = '#202A24';
const paper = '#F4F5EF';
const surface = '#FFFFFF';
const muted = '#8B958D';
const lime = '#DDFB73';
const warm: RGB = [1, 0.75, 0.45];
const cool: RGB = [0.63, 0.77, 1];
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const colorHex = (rgb: RGB) => '#' + rgb.map((value) => Math.round(clamp(value, 0, 1) * 255).toString(16).padStart(2, '0')).join('');
const kindLabel: Record<LightKind, string> = { area: '面光源', point: '点光源', spot: '聚光灯' };
const kindIcon: Record<LightKind, React.ComponentProps<typeof Ionicons>['name']> = { area: 'sunny-outline', point: 'ellipse-outline', spot: 'flashlight-outline' };

function lightFromRevision(revision: LightingRevisionDTO): LightDraft[] { return photoLightsFromSnapshot(revision.lights); }


export function PhotoEditorScreen({ id, uri, sourceAssetId, localStore, history, revisionId }: {
  id: string;
  uri: string;
  sourceAssetId: string;
  localStore: LocalStore;
  history: readonly LightingRevisionDTO[];
  revisionId?: string;
}) {
  const insets = useSafeAreaInsets();
  const preview = useRef<PhotoRelightPreviewHandle>(null);
  const discarding = useRef(false);
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {discarding.current = false; setFocused(true); return () => setFocused(false);}, []));
  const [previewReady, setPreviewReady] = useState(false);
  const [interactionMode, setInteractionMode] = useState<'light' | 'aim'>('light');
  const [lights, setLights] = useState<LightDraft[]>([]);
  const transaction = useRef<LightTransaction | null>(null);
  const leaveIntent = useRef<'back' | 'source'>('back');
  const [fullscreen, setFullscreen] = useState(false);
  const [comparing, setComparing] = useState(false);
  const [bulbDisplayMode, setBulbDisplayMode] = useState<'body' | 'outline' | 'hidden'>('body');
  const [localHistory, setLocalHistory] = useState(history);
  const saveInFlight = useRef<Promise<string | null> | null>(null);
  const headRef = useRef<string | null>(null);
  const sourcePresetRef=useRef<string|undefined>(undefined);
  const [groupMode, setGroupMode] = useState<'replace' | 'append'>('replace');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [templateInteractive,setTemplateInteractive]=useState(false);
  const [templateMode,setTemplateMode]=useState<'save'|'library'|null>(null);
  const [templateCylinder,setTemplateCylinder]=useState<CylinderReference>();
  const [imageSize,setImageSize]=useState<{width:number;height:number}>();
  const [templatePlacements,setTemplatePlacements]=useState<readonly TemplatePlacement[]>([]);
  const [reopenTemplate,setReopenTemplate]=useState<TemplatePlacement|null>(null);
  const placementsRef=useRef<readonly TemplatePlacement[]>([]);
  function setPlacements(value:readonly TemplatePlacement[]){placementsRef.current=value;setTemplatePlacements(value);}
  function previewOwner(){const value=preview.current;if(!value)throw new Error('请等待照片预览就绪');return value;}
  function openTemplates(mode:'save'|'library',placement:TemplatePlacement|null=null){setReopenTemplate(placement);setPanel(null);setTemplateMode(mode);setComparing(false);setViewMode('relight');}

  const [viewMode, setViewMode] = useState<ViewMode>('relight');
  const [ambientExposure, setAmbientExposure] = useState(0.50);
  const exposureRef = useRef(0.50);
  const savedExposureRef = useRef(0.50);

  function updateExposure(value: number) {
    const next = Math.round(clamp(value, 0, 1.20) * 20) / 20;
    exposureRef.current = next; setAmbientExposure(next); setDirty(true); setNotice('');
    preview.current?.previewExposure(next);
  }
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const [groups, setGroups] = useState<PhotoLightGroup[]>([]);
  const [selectedGroup, setSelectedGroup] = useState<PhotoLightGroup | null>(null);
  const [groupName, setGroupName] = useState('我的灯光组');
  const [draftName, setDraftName] = useState('人像练习');
  const [hexInput, setHexInput] = useState('#FFD8A8');


  const templateOwner:CylinderTemplateOwner={
    settle:async()=>{await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));const snapshot=await previewOwner().capture(exposureRef.current);const captured=photoLightsFromSnapshot(snapshot.lights);setLights(captured);return {lights:photoNativeDrafts(captured),ambientExposure:snapshot.ambientExposure??exposureRef.current};},
    setCylinder:value=>previewOwner().setTemplateCylinder(value),
    initializeCylinder:()=>previewOwner().placeTemplateCylinder(),
    setTool:tool=>previewOwner().setTemplateTool(tool),
    flushCylinder:()=>previewOwner().settleTemplateCylinder(),
    faceCamera:async()=>{await previewOwner().faceTemplateCylinderCamera();},
    preview:(value,exposure)=>previewOwner().setTemplatePreview(photoLightsFromDrafts(value),exposure),
    clear:async()=>{if(preview.current){await preview.current.clearTemplatePreview();await preview.current.setTemplateCylinder(null);}},
    apply:async(value,exposure,placement,mode,replacing)=>{const next=photoLightsFromDrafts(value);await previewOwner().applyTemplate(next,exposure);setLights(next);exposureRef.current=exposure;setAmbientExposure(exposure);setSelectedId(placement.lightIds[0]??null);sourcePresetRef.current=placement.presetRevisionId;setPlacements(mode==='append'?[...placementsRef.current.filter(item=>item!==replacing&&!item.lightIds.some(id=>placement.lightIds.includes(id))),placement]:[placement]);setDirty(true);transaction.current=null;},
  };

  const cancelTemplateRef=useRef(()=>{});
  useEffect(()=>{cancelTemplateRef.current=()=>{void templateOwner.clear().then(()=>{setTemplateMode(null);setReopenTemplate(null);}).catch(cause=>setError(cause instanceof Error?cause.message:'取消模板失败'));};});
  useEffect(()=>{
    if(!templateMode||!focused)return;
    const subscription=BackHandler.addEventListener('hardwareBackPress',()=>{cancelTemplateRef.current();return true;});
    return()=>subscription.remove();
  },[templateMode,focused]);

  useEffect(() => {if (!notice) return; const timer = setTimeout(() => setNotice(''), 3500); return () => clearTimeout(timer);}, [notice]);

  useEffect(() => { void listPhotoLightGroups(localStore).then(setGroups).catch(() => {}); }, [localStore]);


  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const project = await localStore.projects.get(id);
        const selectedRevisionId = revisionId ?? project.headRevisionId;
        const revision = selectedRevisionId ? await localStore.projects.getRevision(selectedRevisionId) : null;
        if (!active) return;
        setDraftName(project.name || '人像练习');
        const loaded = revision ? lightFromRevision(revision) : [];
        setLights(loaded);setPlacements(revision?.templatePlacements??[]);sourcePresetRef.current=revision?.sourcePresetRevisionId;
        if (loaded.filter(light => light.enabled !== false).length > 8) setPanel('manage');

        const exposure = revision?.ambientExposure ?? 0.50;
        exposureRef.current = exposure; savedExposureRef.current = exposure; setAmbientExposure(exposure);
        setSelectedId(loaded[0]?.id ?? null);
        headRef.current = project.headRevisionId ?? null;
        setDirty(Boolean(revisionId && revisionId !== project.headRevisionId));
      } catch (cause) {
        if (active) setError(cause instanceof Error ? cause.message : '读取布光方案失败');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [id, localStore, revisionId]);

  const selected = lights.find((light) => light.id === selectedId) ?? null;
  const enabledCount = enabledLightCount(lights);
  const angles = selected ? photoLightAngles(selected) : {horizontal: 0, vertical: 0, roll: 0};
  const requiresSelection = enabledCount > 8;
  const isDialog = panel === 'draft' || panel === 'saveGroup' || panel === 'exit';
  const areaWidth = selected ? photoAreaDimensions(selected).width : 0.3, areaHeight = selected ? photoAreaDimensions(selected).height : 0.2, softness = selected?.softness ?? 0.65;

  function toggleLight(light: LightDraft) {
    if (light.enabled === false && enabledCount >= 8) {setError('最多同时启用 8 盏灯，请先关闭其他灯光'); return;}
    setLights(current => current.map(item => item.id === light.id ? {...item, enabled: item.enabled === false} : item));
    setDirty(true); setError('');
  }

  function updateLight(patch: Partial<LightDraft>) {
    if (!selectedId) return;
    setLights((current) => current.map((light) => light.id === selectedId ? { ...light, ...(patch.orientationQuat?{aimTarget:undefined}:{}), ...patch } : light));
    setDirty(true);
    setNotice('');
  }

  function beginTransaction(kind: LightTransaction['kind'], lightId?: string) {
    transaction.current = {kind, lightId, baseline: {lights: copyPhotoLights(lights), selectedId, dirty}};
  }

  function addLight(kind: LightKind) {
    if (enabledCount >= 8) {setError('最多同时启用 8 盏灯，请先在灯光管理中关闭一盏'); setPanel('manage'); return;}
    beginTransaction('new');
    const light = createPhotoLight(kind, lights.length);
    setLights(current => [...current, light]); setSelectedId(light.id); setDirty(true);
    setPanel('presets'); setViewMode('relight'); setNotice(''); setError('');
  }

  function save(forceCommit = true): Promise<string | null> {
    if (saveInFlight.current) return saveInFlight.current;
    const task = (async () => {
      if (requiresSelection) {setError('请先选择最多 8 盏启用的灯光'); setPanel('manage'); return null;}
      setSaving(true); setError('');
      try {
        const project = await localStore.projects.get(id);
        if ((project.headRevisionId ?? null) !== headRef.current) throw new Error('项目已在其他位置更新，请返回项目列表后重新打开。');
        const expectedHead = headRef.current;
        const {revisionId: nextId, snapshot, created} = await resolveCapturedPhotoRevision({
          savedRevisionId: expectedHead, forceCommit,
          capture: async () => {
            // Final React slider state reaches the controller before it drains native gestures.
            await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
            const owner = preview.current;
            if (!owner) throw new Error('照片预览尚未准备好');
            // capture drains native gestures before applying the final lighting/exposure draft.
            const snapshot = await owner.capture(exposureRef.current);
            const templatePlacements=pruneTemplatePlacements(placementsRef.current,snapshot.lights.map(light=>light.lightId));
            return {snapshot:{...snapshot,templatePlacements}, lighting: {lights: photoLightsFromSnapshot(snapshot.lights), ambientExposure: snapshot.ambientExposure,templatePlacements,sourcePresetRevisionId:sourcePresetRef.current}};
          },
          readSavedLighting: async savedId => {
            const revision = await localStore.projects.getRevision(savedId);
            return {lights: lightFromRevision(revision), ambientExposure: revision.ambientExposure,templatePlacements:revision.templatePlacements,sourcePresetRevisionId:revision.sourcePresetRevisionId};
          },
          commit: snapshot => localStore.projects.commitRevision(id, expectedHead, {...snapshot,templatePlacements:pruneTemplatePlacements(placementsRef.current,snapshot.lights.map(light=>light.lightId))},sourcePresetRef.current),
        });
        const capturedLights = photoLightsFromSnapshot(snapshot.lights);
        setLights(capturedLights); headRef.current = nextId;
        const exposure = snapshot.ambientExposure ?? 0.50;
        exposureRef.current = exposure; savedExposureRef.current = exposure; setAmbientExposure(exposure);
        setDirty(false); transaction.current = null; setPanel(null); setNotice(created ? '已保存到本机项目' : '布光已就绪');
        const revision = created ? await localStore.projects.getRevision(nextId).catch(() => null) : null;
        if (revision) setLocalHistory(current => [revision, ...current.filter(item => item.revisionId !== nextId)]);
        return nextId;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : '保存失败，请重试'); return null;
      } finally {setSaving(false);}
    })();
    saveInFlight.current = task;
    void task.finally(() => {saveInFlight.current = null;});
    return task;
  }

  async function nextStep() {
    if (!(await save(false))) return;
    setPanel('complete');
  }

  async function exportRevision(type: 'image' | 'lights') {
    const committedId = await save(false);
    if (!committedId) return;
    setPanel(null); router.push({pathname: '/export/[id]', params: {id, revisionId: committedId, type}});
  }

  function finishLeaving() {if (leaveIntent.current === 'source') router.push('/source'); else router.back();}
  function leaveEditor(intent: 'back' | 'source' = 'back') {
    if(templateMode){void templateOwner.clear().then(()=>{setTemplateMode(null);setReopenTemplate(null);}).catch(cause=>setError(cause instanceof Error?cause.message:'取消模板失败'));return;}
    leaveIntent.current = intent;
    if (dirty) setPanel('exit'); else finishLeaving();
  }

  async function discardChangesAndLeave() {
    discarding.current = true; setSaving(true); setError('');
    try {
      const project = await localStore.projects.get(id);
      const persisted = project.headRevisionId ? await localStore.projects.getRevision(project.headRevisionId) : null;
      const restored = persisted ? lightFromRevision(persisted) : [];setPlacements(persisted?.templatePlacements??[]);sourcePresetRef.current=persisted?.sourcePresetRevisionId;
      const exposure = persisted?.ambientExposure ?? .5;
      setLights(restored); setSelectedId(restored.some(light => light.id === selectedId) ? selectedId : restored[0]?.id ?? null);
      exposureRef.current = exposure; savedExposureRef.current = exposure; setAmbientExposure(exposure);
      headRef.current = project.headRevisionId ?? null; setDraftName(project.name || '人像练习');
      transaction.current = null; setDirty(false); setPanel(null); setNotice(''); setComparing(false); setInteractionMode('light');
      finishLeaving();
    } catch (cause) {
      discarding.current = false; setError(cause instanceof Error ? cause.message : '读取已保存的项目失败');
    } finally {setSaving(false);}
  }

  async function saveNamedDraft() {
    if (!draftName.trim()) {setError('请输入项目名称'); return;}
    if (!(await save())) return;
    try {await localStore.projects.updateMetadata(id, {name: draftName.trim()}); setNotice('草稿已保存到本机项目'); setPanel(null);}
    catch (cause) {setError(cause instanceof Error ? cause.message : '项目命名失败');}
  }

  async function saveGroup() {
    if (!groupName.trim()) {setError('请输入灯光组名称'); return;}
    if (!lights.length) {setError('请先添加灯光'); return;}
    try {const group = await savePhotoLightGroup(localStore, groupName, lights); setGroups(current => [group, ...current]); setPanel(null); setNotice('灯光组已保存到本机'); setError('');}
    catch (cause) {setError(cause instanceof Error ? cause.message : '保存灯光组失败');}
  }

  function previewGroup(group: PhotoLightGroup) {
    beginTransaction('group'); setSelectedGroup(group); setGroupMode('replace'); setError('');
    try {
      const trial = trialPhotoGroup(lights, group.lights, 'replace', nextPhotoTrialId());
      setLights(trial); setSelectedId(trial[0]?.id ?? null); setViewMode('relight'); setDirty(true); setPanel('groupDetail');
    } catch (cause) {transaction.current = null; setError(cause instanceof Error ? cause.message : String(cause));}
  }

  function applyGroup(mode: 'replace' | 'append') {
    if (!selectedGroup || !transaction.current) return;
    try {
      const trial = trialPhotoGroup(transaction.current.baseline.lights, selectedGroup.lights, mode, nextPhotoTrialId());
      setLights(trial); setSelectedId(trial[mode === 'append' ? transaction.current.baseline.lights.length : 0]?.id ?? null);
      setGroupMode(mode); setDirty(true); setError('');
    } catch (cause) {setError(cause instanceof Error ? cause.message : String(cause));}
  }

  function saveHexColor() {
    if (!selected || !/^#[0-9a-fA-F]{6}$/.test(hexInput)) { setError('请输入 6 位 HEX 颜色，例如 #FFD8A8'); return; }
    const rgb = [1, 3, 5].map((start) => parseInt(hexInput.slice(start, start + 2), 16) / 255) as unknown as RGB;
    updateLight({ rgb, colorTemperatureK: undefined }); setError(''); setPanel('adjust');
  }

  function openLightEditor(lightId: string) {
    if ((transaction.current?.lightId === lightId) || (transaction.current?.kind === 'new' && selectedId === lightId)) {setPanel('adjust'); return;}
    transaction.current = null;
    transaction.current = {kind: 'edit', lightId, baseline: {lights: copyPhotoLights(lights), selectedId: lightId, dirty}};
    setSelectedId(lightId); setPanel('adjust'); setInteractionMode('light'); setError('');
  }
  function cancelTransaction(nextPanel: Panel = null) {
    const pending = transaction.current;
    if (pending) {const restored = rollbackLightTransaction(lights, pending); setLights(restored.lights); setSelectedId(restored.selectedId); setDirty(restored.dirty || exposureRef.current !== savedExposureRef.current); transaction.current = null;}
    setInteractionMode('light'); setPanel(nextPanel); setError('');
  }
  function confirmTransaction() {transaction.current = null; setPanel(null); setDirty(true); setInteractionMode('light'); setNotice('灯光更改已应用，记得保存草稿');}
  function closePanel() {
    // Collapsing an existing-light editor preserves its local edit session for the next open.
    if (transaction.current?.kind === 'new' || transaction.current?.kind === 'group') cancelTransaction();
    setPanel(null); setError('');
  }
  function deleteLight(lightId: string) {
    const remaining = lights.filter(light => light.id !== lightId); setLights(remaining);setPlacements(pruneTemplatePlacements(placementsRef.current,remaining.map(light=>light.id)));
    if (selectedId === lightId) setSelectedId(remaining[0]?.id ?? null);
    transaction.current = null; setDirty(true);
  }

  if (loading) return <ActivityIndicator style={{ marginTop: 40 }} color={ink} />;

  return <>
    <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
    <View style={{flex: 1, backgroundColor: paper, paddingTop: fullscreen ? 0 : insets.top}}>
      {!fullscreen ? <>
        <View pointerEvents={templateMode?'none':'auto'} style={{height: 60, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 10}}>
          <Pressable onPress={() => leaveEditor()} accessibilityLabel="返回" style={{width: 40, height: 40, borderRadius: 15, backgroundColor: surface, alignItems: 'center', justifyContent: 'center'}}><WorkbenchIcon name="back" /></Pressable>
          <View style={{flex: 1}}><Text style={{color: ink, fontSize: 18, fontWeight: '800'}}>图片布光</Text><Text numberOfLines={1} style={{color: muted, fontSize: 10, marginTop: 3}}>{draftName} · {dirty ? '未保存' : '已存草稿'}</Text></View>
          <Pressable disabled={saving} onPress={() => setPanel('draft')} style={{backgroundColor: surface, borderRadius: 22, paddingHorizontal: 15, paddingVertical: 12}}><Text style={{color: ink, fontSize: 12}}>{saving ? '保存中' : '存草稿'}</Text></Pressable>
          <Pressable disabled={saving || !previewReady} onPress={() => {void nextStep();}} style={{backgroundColor: ink, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 12, opacity: previewReady ? 1 : .5}}><Text style={{color: surface, fontSize: 12}}>下一步</Text></Pressable>
        </View>
        <View pointerEvents={templateMode?'none':'auto'} style={{marginHorizontal: 20, marginBottom: 12, marginTop: 6, height: 36, backgroundColor: '#E8EAE5', borderRadius: 19, padding: 3, flexDirection: 'row'}}>
          {([['camera', '原片'], ['relight', '模拟光效'], ['lightReference', '灯位参考']] as const).map(([mode, label]) => <Pressable key={mode} onPress={() => setViewMode(mode)} accessibilityRole="tab" accessibilityState={{selected: viewMode === mode}} style={{flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: viewMode === mode ? surface : 'transparent', borderRadius: 16}}><Text style={{color: viewMode === mode ? ink : muted, fontSize: 12}}>{label}</Text></Pressable>)}
        </View>
      </> : null}
      <View style={{flex: 1, minHeight: 180, marginHorizontal: fullscreen ? 0 : 16, borderRadius: fullscreen ? 0 : 24, overflow: 'hidden'}}>
        {focused ? <PhotoRelightPreview ref={preview} workspaceId={localStore.workspace.workspaceId} projectId={id} sourceAssetId={sourceAssetId} sourceUri={uri} lights={lights}
          activeLightId={selectedId} interactionMode={templateMode ? templateInteractive?'template':'none' : saving || comparing || panel === 'manage' || viewMode === 'camera' ? 'none' : interactionMode} renderMode={comparing ? 'camera' : viewMode} ambientExposure={ambientExposure} bulbDisplayMode={bulbDisplayMode}
          onSelectLight={lightId => {if (!saving) {setSelectedId(lightId); setInteractionMode('light');}}} onAimComplete={() => {setInteractionMode('light'); setNotice('已完成瞄准');}}
          onTemplateCylinderChange={value=>setTemplateCylinder(current=>JSON.stringify(current)===JSON.stringify(value)?current:value)} onImageSizeChange={value=>setImageSize(current=>current?.width===value.width&&current.height===value.height?current:value)}
          onReadyChange={setPreviewReady} onLightsChange={value => {if (!discarding.current) {setLights(value); setDirty(true);}}} /> : <View style={{flex: 1, backgroundColor: '#171D20'}} />}
        {!templateMode?<PreviewControls fullscreen={fullscreen}>
          <View pointerEvents="none" style={{position: 'absolute', top: fullscreen ? 16 : 18, left: 16, backgroundColor: '#343F34B8', paddingHorizontal: 18, paddingVertical: 7, borderRadius: 18}}><Text style={{color: surface, fontSize: 12}}>{comparing || viewMode === 'camera' ? '原片' : viewMode === 'lightReference' ? '灯位参考' : '效果预览'}</Text></View>
          <Pressable onPress={() => setFullscreen(value => !value)} hitSlop={6} accessibilityRole="button" accessibilityLabel={fullscreen ? '退出全屏' : '全屏预览'} style={{position: 'absolute', right: 16, top: 16, width: 32, height: 32, backgroundColor: '#56614BC0', borderRadius: 10, alignItems: 'center', justifyContent: 'center'}}><WorkbenchIcon name="fullscreen" /></Pressable>
          {viewMode !== 'camera' && !comparing ? <View testID="photo-light-rail" style={{position: 'absolute', right: 16, top: fullscreen ? 68 : 66, maxHeight: '65%', backgroundColor: '#F6F8F0F5', borderRadius: 22, padding: 5, alignItems: 'center'}}>
            <ScrollView showsVerticalScrollIndicator={false} contentContainerStyle={{gap: 5}}>{lights.map((light, index) => <Pressable key={light.id} testID={`photo-light-${light.id}`} onPress={() => {setSelectedId(light.id); openLightEditor(light.id);}} accessibilityLabel={`编辑灯光 ${index + 1} ${kindLabel[light.kind]}`} accessibilityState={{selected: selectedId === light.id}} style={{width: 38, height: 44, borderRadius: 15, borderWidth: selectedId === light.id ? 2 : 0, borderColor: lime, backgroundColor: '#EAEFE2', opacity: light.enabled === false ? .45 : 1, alignItems: 'center', justifyContent: 'center'}}><LightIcon kind={light.kind} /></Pressable>)}</ScrollView>
            <Pressable onPress={() => {transaction.current = null; setPanel('manage');}} accessibilityLabel="灯光管理" style={{paddingVertical: 13}}><Text style={{color: ink, fontSize: 10}}>管理</Text></Pressable>
          </View> : null}
          {interactionMode === 'aim' ? <View pointerEvents="none" style={{position: 'absolute', bottom: 60, left: 18, right: 70, backgroundColor: '#202A24D9', padding: 10, borderRadius: 12}}><Text style={{color: surface, fontSize: 12}}>点击照片上的目标，完成一次瞄准</Text></View> : null}
          <View style={{position: 'absolute', left: 16, right: 16, bottom: 20, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center'}}>
            <Pressable onPress={() => setPanel('scene')} accessibilityLabel="场景亮度与灯体显示" style={{backgroundColor: '#343F34CC', borderRadius: 18, paddingHorizontal: 18, paddingVertical: 7}}><Text style={{color: surface, fontSize: 12}}>场景亮度 · {ambientExposure.toFixed(2)}</Text></Pressable>
            <Text style={{color: '#E3E7DD', fontSize: 10}}>01 / 01</Text>
          </View>
          {notice || error ? <View pointerEvents="none" style={{position: 'absolute', left: 16, right: 68, top: fullscreen ? 60 : 57, backgroundColor: error ? '#863D35E8' : '#202A24E8', borderRadius: 12, padding: 11}}><Text accessibilityRole={error ? 'alert' : undefined} style={{color: surface, fontSize: 12}}>{error || notice}</Text></View> : null}
        </PreviewControls>:null}
      </View>
      {!fullscreen && !templateMode ? <View style={{paddingHorizontal: 20, paddingTop: 14, paddingBottom: Math.max(insets.bottom, 14)}}>
        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 11}}><Text style={{color: ink, fontWeight: '800', fontSize: 18}}>当前布光</Text><Pressable onPress={() => setPanel('manage')} style={{backgroundColor: surface, borderRadius: 20, paddingHorizontal: 20, paddingVertical: 7}}><Text style={{color: muted, fontSize: 12}}>{lights.length} 盏灯</Text></Pressable></View>
        <View style={{backgroundColor: surface, borderRadius: 26, height: 78, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 14}}>
          <Pressable onPress={() => leaveEditor('source')} style={{alignItems: 'center', width: 54, gap: 9}}><WorkbenchIcon name="folder" /><Text style={{color: muted, fontSize: 10}}>更换素材</Text></Pressable>
          <Pressable onPress={() => setPanel(current => current === 'addChoice' ? null : 'addChoice')} accessibilityLabel="添加灯光" style={{backgroundColor: lime, width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center'}}><WorkbenchIcon name="add" /></Pressable>
          <Pressable onPressIn={() => setComparing(true)} onPressOut={() => setComparing(false)} accessibilityLabel="长按看原片" style={{alignItems: 'center', width: 62, gap: 9}}><WorkbenchIcon name="eye" /><Text style={{color: muted, fontSize: 10}}>长按看原片</Text></Pressable>
        </View>
      </View> : !templateMode?<Pressable onPressIn={() => setComparing(true)} onPressOut={() => setComparing(false)} accessibilityLabel="全屏长按看原片" style={{position: 'absolute', bottom: Math.max(insets.bottom, 18), alignSelf: 'center', backgroundColor: '#F6F8F0DD', borderRadius: 20, padding: 12}}><WorkbenchIcon name="eye" /></Pressable>:null}

      {templateMode?<CylinderTemplateWorkbench mode={templateMode} store={localStore} owner={templateOwner} space="imageUV" cylinder={templateCylinder??reopenTemplate?.cylinder} initialPlacement={reopenTemplate??undefined} onInteractionEnabledChange={setTemplateInteractive} imageSize={imageSize} onClose={()=>{setTemplateMode(null);setReopenTemplate(null);}}/>:null}
      {panel === 'manage' ? <View testID="photo-light-management" style={{position: 'absolute', right: 28, top: fullscreen ? insets.top + 80 : insets.top + 170, width: 296, maxHeight: '60%', backgroundColor: '#F7F8F0', borderRadius: 26, padding: 12, shadowColor: '#000', shadowOpacity: .15, shadowRadius: 15, elevation: 8}}>
        <View style={{flexDirection: 'row', alignItems: 'center', padding: 5, marginBottom: 8}}><View style={{flex: 1}}><Text style={{color: ink, fontWeight: '800', fontSize: 17}}>灯光管理</Text><Text style={{color: muted, fontSize: 11, marginTop: 5}}>{lights.length} 盏灯 · {enabledCount} 盏开启</Text></View><Pressable onPress={() => setPanel(null)} style={{backgroundColor: surface, borderRadius: 18, padding: 9}}><Text style={{color: muted, fontSize: 12}}>收起</Text></Pressable></View>
        <ScrollView showsVerticalScrollIndicator={false}>
          {requiresSelection ? <Text accessibilityRole="alert" style={{color: '#B54B46', fontSize: 11, lineHeight: 17, margin: 5}}>旧方案保留了全部 {lights.length} 盏灯。请关闭部分灯光，启用不超过 8 盏后预览和保存。</Text> : null}
          {!lights.length ? <Text style={{color: muted, padding: 16}}>还没有灯光，点击 + 开始布光</Text> : null}
          {lights.map((light,index) => <View key={light.id} style={{backgroundColor: surface, borderRadius: 18, padding: 10, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 5}}>
            <Pressable onPress={() => openLightEditor(light.id)} style={{flex: 1}}><Text style={{color: ink, fontWeight: '700', fontSize: 12}}>{index === 0 ? '主光' : `辅光 ${index}`} · {kindLabel[light.kind]}</Text><Text style={{color: muted, fontSize: 10, marginTop: 7}}>{light.colorTemperatureK ? `${light.colorTemperatureK} K` : photoLightColorHex(light)} · 亮度 {Math.round(light.intensity * 100)}%</Text></Pressable>
            <Switch accessibilityLabel={`灯光 ${index + 1} 开关`} value={light.enabled !== false} onValueChange={() => toggleLight(light)} trackColor={{false: '#D6DBD2', true: lime}} thumbColor={light.enabled === false ? surface : ink} style={{transform: [{scale: .7}], marginHorizontal: -7}} />
            <Pressable onPress={() => openLightEditor(light.id)} style={{width: 40, height: 44, borderRadius: 14, backgroundColor: '#EAEFE2', alignItems: 'center', justifyContent: 'center'}}><LightIcon kind={light.kind} /></Pressable>
            <Pressable onPress={() => deleteLight(light.id)} accessibilityLabel={`删除灯光 ${index + 1}`} hitSlop={6}><Ionicons name="trash-outline" size={16} color={muted} /></Pressable>
          </View>)}
        </ScrollView>
        <SheetButton title="存为主体布光模板" disabled={!previewReady} onPress={()=>openTemplates('save')} />
        <SheetButton title="打开模板库" secondary disabled={!previewReady} onPress={()=>openTemplates('library')} />
        {templatePlacements.map((placement,index)=><SheetButton key={index} title={`重新打开模板灯组 ${index+1}`} secondary onPress={()=>openTemplates('library',placement)}/>)}
      </View> : null}

      {panel === 'addChoice' ? <View pointerEvents="box-none" style={{position: 'absolute', inset: 0}}>
        <Pressable onPress={() => setPanel(null)} accessibilityLabel="收起添加选项" style={{position: 'absolute', inset: 0, bottom: Math.max(insets.bottom, 12) + 78}} />
        <View style={{position: 'absolute', bottom: Math.max(insets.bottom, 12) + 148, alignSelf: 'center', flexDirection: 'row', gap: 40}}>
          <Pressable onPress={() => setPanel('add')} accessibilityLabel="添加单个灯光" style={{width: 76, height: 76, borderRadius: 38, backgroundColor: surface, alignItems: 'center', justifyContent: 'center', gap: 10}}><WorkbenchIcon name="single" /><Text style={{color: ink, fontSize: 11}}>单个灯光</Text></Pressable>
          <Pressable onPress={() => openTemplates('library')} accessibilityLabel="从模板库添加灯光" style={{width: 76, height: 76, borderRadius: 38, backgroundColor: lime, alignItems: 'center', justifyContent: 'center', gap: 10}}><WorkbenchIcon name="group" /><Text style={{color: ink, fontSize: 11}}>布光模板</Text></Pressable>
        </View>
      </View> : null}

      {panel && panel !== 'manage' && panel !== 'addChoice' ? <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: isDialog ? 'center' : 'flex-end', backgroundColor: ['adjust', 'presets', 'position', 'color', 'area', 'groups', 'groupDetail', 'addChoice', 'add', 'scene'].includes(panel) ? 'transparent' : '#17211A66' }}>
        <Pressable onPress={closePanel} style={{position: 'absolute', inset: 0}} accessibilityLabel="关闭面板" />
        <View style={{ backgroundColor: paper, borderRadius: isDialog ? 24 : 0, borderTopLeftRadius: 26, borderTopRightRadius: 26, marginHorizontal: isDialog ? 24 : 0, padding: isDialog ? 22 : 20, paddingBottom: isDialog ? 22 : Math.max(insets.bottom, 18), maxHeight: panel === 'adjust' || panel === 'presets' ? '47%' : '68%' }}>
          {!isDialog ? <View style={{width: 44, height: 4, borderRadius: 2, backgroundColor: '#CED4C9', alignSelf: 'center', marginBottom: 14}} /> : null}
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 15 }}>
            {panel === 'adjust' && selected ? <View style={{width: 48, height: 48, borderRadius: 15, backgroundColor: '#EAEFE2', marginRight: 12, alignItems: 'center', justifyContent: 'center'}}><LightIcon kind={selected.kind} /></View> : null}
            <Text style={{ color: ink, fontSize: panel === 'adjust' ? 20 : 22, fontWeight: '800', flex: 1 }}>{({ addChoice: '添加灯光', scene: '场景设置', add: '选择灯光', presets: '参数预设', adjust: selected ? kindLabel[selected.kind] + ' · ' + (lights.findIndex(light => light.id === selected.id) === 0 ? '主光' : '辅光') : '调光面板', manage: '灯光管理', groups: '添加灯光组', groupDetail: selectedGroup?.name ?? '灯光组', saveGroup: '存为灯光组', position: '灯位与朝向', color: '灯光颜色', area: selected?.kind === 'spot' ? '聚光灯 · 专属参数' : '面光源 · 专属参数', draft: '存为草稿', complete: '完成当前布光', exit: '保存后再离开？' } as Record<Exclude<Panel, null>, string>)[panel]}</Text>
            <Pressable onPress={closePanel}><Text style={{ color: muted, fontSize: 12 }}>收起</Text></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 6}}>
          {panel === 'scene' ? <View testID="photo-scene-appearance">
            <Control label="场景亮度" value={ambientExposure} min={0} max={1.2} display={ambientExposure.toFixed(2)} onChange={updateExposure} />
            <Pressable onPress={() => updateExposure(.5)}><Text style={{color: muted, fontSize: 12, marginBottom: 18}}>重置亮度</Text></Pressable>
            <Text style={{color: ink, fontSize: 13, fontWeight: '700', marginBottom: 10}}>灯体显示</Text>
            <View style={{flexDirection: 'row', gap: 8}}>{([['body','实体'],['outline','线框'],['hidden','隐藏']] as const).map(([mode,label]) => <Pressable key={mode} onPress={() => setBulbDisplayMode(mode)} accessibilityRole="radio" accessibilityState={{checked: bulbDisplayMode === mode}} style={{flex: 1, padding: 13, borderRadius: 18, backgroundColor: bulbDisplayMode === mode ? lime : surface, alignItems: 'center'}}><Text style={{color: ink}}>{label}</Text></Pressable>)}</View>
          </View> : null}
          {panel === 'add' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>为画面增加一盏合适的光</Text>
            <View style={{ flexDirection: 'row', gap: 9 }}>{(['point', 'area', 'spot'] as const).map((kind) => <Pressable key={kind} onPress={() => addLight(kind)} style={{ flex: 1, backgroundColor: surface, borderRadius: 15, paddingVertical: 17, alignItems: 'center', gap: 9 }}><Ionicons name={kindIcon[kind]} size={25} color={ink} /><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>{kindLabel[kind]}</Text></Pressable>)}</View>
          </> : null}
          {panel === 'presets' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>选择起点，也可以稍后手动调节</Text>
            {[{ name: '柔光口播', hint: '自然提亮面部', rgb: warm, intensity: 0.8 }, { name: '夜间暖光', hint: '温暖、氛围感', rgb: warm, intensity: 0.6 }, { name: '冷调轮廓', hint: '突出人物边缘', rgb: cool, intensity: 0.5 }].map((preset) =>
              <Pressable key={preset.name} onPress={() => { updateLight({ rgb: preset.rgb, intensity: preset.intensity, colorTemperatureK: undefined }); }} style={{ backgroundColor: surface, borderRadius: 13, padding: 13, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }}><View style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: colorHex(preset.rgb), alignItems: 'center', justifyContent: 'center' }}><Ionicons name="sunny" size={17} color={ink} /></View><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '700' }}>{preset.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{preset.hint}</Text></View><Ionicons name="chevron-forward" size={16} color={muted} /></Pressable>)}
            <View style={{flexDirection: 'row', gap: 8}}><SheetButton title="取消" onPress={closePanel} secondary /><SheetButton title="应用预设" onPress={confirmTransaction} /></View>
            <Pressable onPress={() => setPanel('adjust')} style={{ backgroundColor: ink, borderRadius: 15, padding: 13, alignItems: 'center', marginTop: 4 }}><Text style={{ color: surface, fontWeight: '700' }}>手动调整</Text></Pressable>
          </> : null}
          {panel === 'adjust' && selected ? <>
            <View style={{ flexDirection: 'row', gap: 7, marginBottom: 16 }}>
              <Pressable onPress={() => setPanel('adjust')} style={{ flex: 1, backgroundColor: ink, padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: surface, fontSize: 12 }}>灯光属性</Text></Pressable>
              <Pressable onPress={() => {setHexInput(photoLightColorHex(selected)); setPanel('color');}} style={{ flex: 1, backgroundColor: '#E6EAE3', padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: ink, fontSize: 12 }}>颜色</Text></Pressable>
            </View>
            <Control label="亮度" value={selected.intensity} min={0} max={4} display={Math.round(selected.intensity * 100) + '%'} onChange={(intensity) => updateLight({ intensity })} />
            <Control label={selected.colorTemperatureK === undefined ? '色温（当前 RGB）' : '色温'} value={selected.colorTemperatureK ?? 4500} min={2700} max={8000} display={`${Math.round(selected.colorTemperatureK ?? 4500)} K`} onChange={(colorTemperatureK) => updateLight({colorTemperatureK: Math.round(colorTemperatureK)})} />
            <View style={{ flexDirection: 'row', gap: 8 }}><Pressable onPress={() => { cancelTransaction(); }} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink }}>取消</Text></Pressable><Pressable disabled={!previewReady || saving} onPress={confirmTransaction} style={{ flex: 2, backgroundColor: lime, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '800' }}>保存更改</Text></Pressable></View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginTop: 14 }}>
              <Pressable onPress={() => setPanel('position')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>灯位与朝向  →</Text></Pressable>
              <Pressable onPress={() => { setHexInput(photoLightColorHex(selected)); setPanel('color'); }}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>更多颜色  →</Text></Pressable>
              {selected.kind !== 'point' ? <Pressable onPress={() => setPanel('area')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>{selected.kind === 'area' ? '面光参数  →' : '聚光参数  →'}</Text></Pressable> : null}
            </View>
          </> : null}
          {panel === 'groups' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 10 }}>选择一组灯光，预览后应用到当前照片</Text>
            <View>{groups.map((group) => <Pressable key={group.id} onPress={() => { previewGroup(group); }} style={{ backgroundColor: surface, borderRadius: 13, marginBottom: 8, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}><Image source={{uri}} contentFit="cover" style={{width: 78, height: 78, borderRadius: 16}} /><View style={{flex: 1}}><Text style={{color: ink, fontSize: 17, fontWeight: '800'}}>{group.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{group.lights.length} 盏灯 · {group.id.startsWith('builtin-') ? '推荐' : '本机保存'}</Text></View><WorkbenchIcon name="arrow" /></Pressable>)}</View>
            <SheetButton title="新建灯光组" onPress={() => setPanel('saveGroup')} />
          </> : null}
          {panel === 'groupDetail' && selectedGroup ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 12 }}>灯光配置预览 · {selectedGroup.lights.length} 盏灯</Text>
            {requiresSelection ? <Text accessibilityRole="alert" style={{color: '#B54B46', fontSize: 12, lineHeight: 18, marginBottom: 10}}>已保留全部旧灯光。请关闭部分灯光，启用不超过 8 盏后确认应用。</Text> : null}
            {lights.map((light, index) => <View key={light.id} style={{backgroundColor: surface, borderRadius: 12, padding: 12, marginBottom: 7, flexDirection: 'row', alignItems: 'center', gap: 8}}><Text style={{color: ink, fontSize: 12, flex: 1}}>{index + 1}. {kindLabel[light.kind]}</Text><Text style={{color: muted, fontSize: 11}}>亮度 {Math.round(light.intensity * 100)}%</Text><Switch accessibilityLabel={`预览灯光 ${index + 1} 开关`} value={light.enabled !== false} onValueChange={() => toggleLight(light)} trackColor={{false: '#D6DBD2', true: lime}} thumbColor={light.enabled === false ? surface : ink} /></View>)}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 13 }}><SheetButton title={groupMode === 'replace' ? '✓ 替换当前灯光' : '替换当前灯光'} onPress={() => applyGroup('replace')} secondary /><SheetButton title={groupMode === 'append' ? '✓ 追加到当前场景' : '追加到当前场景'} onPress={() => applyGroup('append')} /></View><View style={{flexDirection: 'row', gap: 8}}><SheetButton title="取消预览" onPress={() => {cancelTransaction(); setPanel('groups');}} secondary /><SheetButton title="确认应用" disabled={requiresSelection} onPress={confirmTransaction} /></View>
          </> : null}
          {panel === 'saveGroup' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 12 }}>保存当前灯光配置，之后可在照片项目中复用。</Text>
            <TextInput value={groupName} onChangeText={setGroupName} placeholder="灯光组名称" maxLength={40} style={{ backgroundColor: surface, color: ink, borderRadius: 13, padding: 13, fontSize: 14, marginBottom: 8 }} />
            <Text style={{ color: muted, fontSize: 11, marginBottom: 16 }}>{lights.length} 盏灯 · 照片相对灯位 · 保存在此设备</Text>
            <View style={{flexDirection: 'row', gap: 12}}><SheetButton title="取消" onPress={closePanel} secondary /><SheetButton title="保存灯光组" tone="ink" onPress={() => {void saveGroup();}} /></View>
          </> : null}
          {panel === 'position' && selected ? <>
            <SheetButton title="将选中灯光移回画面" secondary onPress={()=>{if(selected)void previewOwner().bringLightIntoView(selected.id).catch(cause=>setError(cause instanceof Error?cause.message:'移动失败'));}}/>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 14 }}>拖动画面上的灯位，或在这里精确调整位置。</Text>
            <Control label="水平位置" value={selected.u} min={0} max={1} display={`${Math.round(selected.u * 100)}%`} onChange={(u) => updateLight({ u })} />
            <Control label="高度" value={photoHeight(selected.v)} min={0} max={1} display={`${Math.round((1 - selected.v) * 100)}%`} onChange={(height) => updateLight({ v: photoVFromHeight(height) })} />
            <Control label="前后位置 / 原图短边" value={selected.zPreview} min={PHOTO_DEPTH_MIN} max={PHOTO_DEPTH_MAX} display={selected.zPreview.toFixed(2)} onChange={(zPreview) => updateLight({ zPreview })} />
            {selected.kind !== 'point' ? <>
              <Control label="水平角度" value={angles.horizontal} min={-180} max={180} display={`${Math.round(angles.horizontal)}°`} onChange={horizontal => updateLight({orientationQuat: photoLightOrientation(horizontal, angles.vertical, angles.roll)})} />
              <Control label="俯仰角度" value={angles.vertical} min={-89} max={89} display={`${Math.round(angles.vertical)}°`} onChange={vertical => updateLight({orientationQuat: photoLightOrientation(angles.horizontal, vertical, angles.roll)})} />
              {selected.kind === 'area' ? <Control label="灯面旋转" value={angles.roll} min={-180} max={180} display={`${Math.round(angles.roll)}°`} onChange={roll => updateLight({orientationQuat: photoLightOrientation(angles.horizontal, angles.vertical, roll)})} /> : null}
              <SheetButton title="在照片上选点瞄准" onPress={() => {setInteractionMode('aim'); setPanel(null);}} secondary />
            </> : null}
            <SheetButton title="拖动灯位" onPress={() => {setInteractionMode('light'); setPanel(null);}} />
          </> : null}
          {panel === 'color' && selected ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>选择常用灯光色，或输入 HEX 颜色</Text>
            <View style={{ flexDirection: 'row', gap: 12, marginBottom: 16 }}>{(['#FFCD9A', '#FFE8C1', '#FFFFFF', '#A9C8F5', '#D8B8E7', '#DDFB73'] as const).map((hex) => <Pressable key={hex} onPress={() => setHexInput(hex)} style={{ flex: 1, aspectRatio: 1, backgroundColor: hex, borderRadius: 30, borderWidth: hexInput === hex ? 3 : 1, borderColor: hexInput === hex ? ink : '#D8DED4' }} />)}</View>
            <TextInput value={hexInput} onChangeText={setHexInput} autoCapitalize="characters" maxLength={7} placeholder="#FFD8A8" style={{ backgroundColor: surface, color: ink, borderRadius: 13, padding: 13, marginBottom: 15 }} />
            <View style={{flexDirection: 'row', gap: 12}}><SheetButton title="取消" onPress={() => setPanel('adjust')} secondary /><SheetButton title="保存颜色" onPress={saveHexColor} /></View>
          </> : null}
          {panel === 'area' && selected ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>{selected.kind === 'area' ? '宽高以原图短边为单位，随照片几何一起预览。' : '聚光角为完整光锥角，柔和度控制边缘过渡。'}</Text>
            {selected.kind === 'area' ? <>
              <Control label="矩形宽度" value={areaWidth} min={0.02} max={1} display={`${areaWidth.toFixed(2)} × 原图短边`} onChange={areaWidth => updateLight({areaWidth})} />
              <Control label="矩形高度" value={areaHeight} min={0.02} max={1} display={`${areaHeight.toFixed(2)} × 原图短边`} onChange={areaHeight => updateLight({areaHeight})} />
            </> : <Control label="聚光全角" value={selected.coneAngleDeg ?? 45} min={5} max={120} display={`${Math.round(selected.coneAngleDeg ?? 45)}°`} onChange={coneAngleDeg => updateLight({coneAngleDeg})} />}
            <Control label="柔和度" value={softness} min={0} max={1} display={`${Math.round(softness * 100)}%`} onChange={(softness)=>updateLight({softness})} />
            <SheetButton title="返回调光" onPress={() => setPanel('adjust')} />
          </> : null}
          {panel === 'draft' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 12 }}>保存当前灯光和项目名称，之后可以继续编辑。</Text>
            <TextInput value={draftName} onChangeText={setDraftName} placeholder="项目名称" maxLength={40} style={{ backgroundColor: surface, color: ink, borderRadius: 13, padding: 13, marginBottom: 10 }} />
            <View style={{flexDirection: 'row', gap: 12}}><SheetButton title="取消" onPress={closePanel} secondary /><SheetButton title={saving ? '保存中…' : '保存草稿'} tone="ink" onPress={() => {void saveNamedDraft();}} /></View>
            {localHistory.length ? <>
              <Text style={{color: ink, fontSize: 12, fontWeight: '700', marginTop: 12, marginBottom: 7}}>历史版本</Text>
              {localHistory.slice(0, 20).map((revision, index) => <Pressable key={revision.revisionId} onPress={() => {const restored = lightFromRevision(revision); const exposure = revision.ambientExposure ?? 0.50; exposureRef.current = exposure; setAmbientExposure(exposure); setLights(restored);setPlacements(revision.templatePlacements??[]);sourcePresetRef.current=revision.sourcePresetRevisionId; setSelectedId(restored[0]?.id ?? null); setDirty(true); setPanel(restored.filter(light => light.enabled !== false).length > 8 ? 'manage' : null); setNotice('已载入历史版本，保存后会创建新版本');}} style={{padding: 10, borderRadius: 10, backgroundColor: surface, marginBottom: 5}}><Text style={{color: ink, fontSize: 11}}>{index === 0 ? '最近保存' : `版本 ${localHistory.length - index}`} · {revision.lights.length} 盏灯 · {new Date(revision.createdAt).toLocaleString()}</Text></Pressable>)}
            </> : null}

          </> : null}
          {panel === 'complete' ? <>
            <Text style={{ color: ink, fontSize: 15, fontWeight: '700', marginBottom: 4 }}>当前照片布光已保存</Text>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 15 }}>{lights.length} 盏灯 · 可继续编辑或选择导出</Text>
            <SheetButton title="保存项目" onPress={() => setPanel('draft')} secondary />
            <SheetButton title="导出效果图片" onPress={() => { setPanel(null); void exportRevision('image'); }} />
            <SheetButton title="导出灯光信息" onPress={() => { setPanel(null); void exportRevision('lights'); }} secondary />
            <Pressable onPress={() => setPanel(null)} style={{ alignItems: 'center', padding: 12 }}><Text style={{ color: muted, fontSize: 12 }}>继续编辑</Text></Pressable>
          </> : null}
          {panel === 'exit' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 16 }}>当前布光有未保存的更改。</Text>
            <SheetButton title="保存并离开" onPress={() => { void save().then((ok) => { if (ok) finishLeaving(); }); }} />
            <SheetButton title="继续编辑" onPress={() => setPanel(null)} secondary />
            <Pressable onPress={() => {void discardChangesAndLeave();}} style={{ alignItems: 'center', padding: 12 }}><Text style={{ color: '#A35338', fontSize: 12 }}>不保存并离开</Text></Pressable>
          </> : null}
          {error ? <Text accessibilityRole="alert" style={{ color: '#B54B46', fontSize: 11, marginTop: 8 }}>{error}</Text> : null}
          </ScrollView>
        </View>
      </View> : null}
      {saving ? <View style={{position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: '#202A2444'}}><ActivityIndicator color={ink} /><Text style={{color: ink, backgroundColor: paper, padding: 10, borderRadius: 10, marginTop: 8}}>正在保存照片布光…</Text></View> : null}
    </View>
  </>;
}

function Control({ label, value, min, max, display, onChange }: { label: string; value: number; min: number; max: number; display: string; onChange(value: number): void }) {
  return <View style={{ marginBottom: 14 }}><View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}><Text style={{color: muted, fontSize: 13}}>{label}</Text><Text style={{ color: ink, fontSize: 22 }}>{display}</Text></View><Slider accessible accessibilityRole="adjustable" accessibilityValue={{min, max, now: value, text: display}} accessibilityLabel={label} minimumValue={min} maximumValue={max} value={value} onValueChange={onChange} onSlidingComplete={onChange} minimumTrackTintColor={lime} maximumTrackTintColor="#E0E5D8" thumbTintColor={ink} /></View>;
}

function SheetButton({ title, onPress, secondary = false, disabled = false, tone = 'lime' }: { title: string; onPress(): void; secondary?: boolean; disabled?: boolean; tone?: 'lime' | 'ink' }) {
  return <Pressable accessibilityRole="button" disabled={disabled} accessibilityState={{disabled}} onPress={onPress} style={{opacity: disabled ? .45 : 1, flex: 1, minHeight: 43, backgroundColor: secondary ? surface : tone === 'ink' ? ink : lime, borderRadius: 14, marginTop: 8, alignItems: 'center', justifyContent: 'center' }}><Text style={{color: tone === 'ink' && !secondary ? surface : ink, fontSize: 13}}>{title}</Text></Pressable>;
}

const workbenchAssets = {
  back: {source: require('../../assets/photo-workbench/back.svg'), width: 9.6, height: 17.6},
  fullscreen: {source: require('../../assets/photo-workbench/fullscreen.svg'), width: 19.6, height: 19.6},
  folder: {source: require('../../assets/photo-workbench/folder.svg'), width: 19.6, height: 15.6},
  add: {source: require('../../assets/photo-workbench/add.svg'), width: 17.6, height: 17.6},
  single: {source: require('../../assets/photo-workbench/single.svg'), width: 21.6, height: 21.6},
  group: {source: require('../../assets/photo-workbench/group.svg'), width: 19.6, height: 15.6},
  arrow: {source: require('../../assets/photo-workbench/arrow.svg'), width: 17.6, height: 13.6},
  eye: {source: require('../../assets/photo-workbench/eye.svg'), width: 21.6, height: 13.6},
};
function WorkbenchIcon({name}: {name: keyof typeof workbenchAssets}) {
  const {source, width, height} = workbenchAssets[name];
  return <Image source={source} contentFit="contain" style={{width, height}} />;
}
function LightIcon({kind}: {kind: LightKind}) {
  return <View style={{width: 28, height: 32, alignItems: 'center', justifyContent: 'center'}}>
    {kind === 'area' ? <><Image source={require('../../assets/photo-workbench/area-body.svg')} style={{width: 24, height: 23, position: 'absolute', top: 1}} /><Image source={require('../../assets/photo-workbench/area-stem.svg')} style={{width: 1.6, height: 6.6, position: 'absolute', top: 24}} /></> : null}
    {kind === 'point' ? <Image source={require('../../assets/photo-workbench/point.svg')} style={{width: 24, height: 24}} /> : null}
    {kind === 'spot' ? <><Image source={require('../../assets/photo-workbench/spot-body.svg')} style={{width: 20, height: 16, position: 'absolute', top: 2}} /><Image source={require('../../assets/photo-workbench/spot-stem.svg')} style={{width: 13.6, height: 12.6, position: 'absolute', top: 18}} /></> : null}
  </View>;
}
