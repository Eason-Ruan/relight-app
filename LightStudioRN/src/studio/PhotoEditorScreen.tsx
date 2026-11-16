import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import {photoLightsFromSnapshot,photoAreaDimensions,photoLightColorHex,PhotoRelightPreview,createPhotoLight,photoLightAngles,photoLightOrientation,type PhotoRelightPreviewHandle,type LightingRevisionDTO,type LocalStore} from '@relight/mobile';
import { Stack, router, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { listPhotoLightGroups, savePhotoLightGroup, type PhotoLight, type PhotoLightGroup } from './photo-light-groups';

type RGB = readonly [number, number, number];
type LightKind = 'area' | 'point' | 'spot';
type LightDraft = PhotoLight;
type Panel = 'add' | 'presets' | 'adjust' | 'manage' | 'groups' | 'groupDetail' | 'saveGroup' | 'position' | 'color' | 'area' | 'draft' | 'complete' | 'exit' | null;
type ViewMode = 'original' | 'effect';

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
  const [focused, setFocused] = useState(false);
  useFocusEffect(useCallback(() => {setFocused(true); return () => setFocused(false);}, []));
  const [previewReady, setPreviewReady] = useState(false);
  const [interactionMode, setInteractionMode] = useState<'light' | 'aim'>('light');
  const [lights, setLights] = useState<LightDraft[]>([]);
  const [savedLights, setSavedLights] = useState<LightDraft[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [headId, setHeadId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('effect');
  const [ambientExposure, setAmbientExposure] = useState(0.50);
  const exposureRef = useRef(0.50);
  const [savedExposure, setSavedExposure] = useState(0.50);
  const [showBulbs, setShowBulbs] = useState(false);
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
        setLights(loaded);
        if (loaded.filter(light => light.enabled !== false).length > 8) setPanel('manage');
        setSavedLights(loaded);
        const exposure = revision?.ambientExposure ?? 0.50;
        exposureRef.current = exposure; setAmbientExposure(exposure); setSavedExposure(exposure);
        setSelectedId(loaded[0]?.id ?? null);
        setHeadId(project.headRevisionId ?? null);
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
  const enabledCount = lights.filter(light => light.enabled !== false).length;
  const angles = selected ? photoLightAngles(selected) : {horizontal: 0, vertical: 0, roll: 0};
  const requiresSelection = enabledCount > 8;
  const areaWidth = selected ? photoAreaDimensions(selected).width : 0.3, areaHeight = selected ? photoAreaDimensions(selected).height : 0.2, softness = selected?.softness ?? 0.65;

  function toggleLight(light: LightDraft) {
    if (light.enabled === false && enabledCount >= 8) {setError('最多同时启用 8 盏灯，请先关闭其他灯光'); return;}
    setLights(current => current.map(item => item.id === light.id ? {...item, enabled: item.enabled === false} : item));
    setDirty(true); setError('');
  }

  function updateLight(patch: Partial<LightDraft>) {
    if (!selectedId) return;
    setLights((current) => current.map((light) => light.id === selectedId ? { ...light, ...patch } : light));
    setDirty(true);
    setNotice('');
  }

  function addLight(kind: LightKind) {
    if (enabledCount >= 8) {setError('最多同时启用 8 盏灯，请先在灯光管理中关闭一盏'); setPanel('manage'); return;}
    const light = createPhotoLight(kind, lights.length);
    setLights((current) => [...current, light]);
    setSelectedId(light.id);
    setDirty(true);
    setPanel('presets');
    setViewMode('effect');
    setNotice('');
  }

  async function save(): Promise<boolean> {
    if (saving) return false;
    if (requiresSelection) {setError('请先选择最多 8 盏启用的灯光'); setPanel('manage'); return false;}
    setSaving(true);
    setError('');
    try {
      const project = await localStore.projects.get(id);
      if ((project.headRevisionId ?? null) !== headId) throw new Error('项目已在其他位置更新，请返回项目列表后重新打开。');
      if (!preview.current) throw new Error('照片预览尚未准备好');
      const snapshot = await preview.current.capture(exposureRef.current);
      const nextId = await localStore.projects.commitRevision(id, headId, snapshot);
      const capturedLights = photoLightsFromSnapshot(snapshot.lights);
      setLights(capturedLights);
      setHeadId(nextId);
      setSavedLights(capturedLights);
      const exposure = snapshot.ambientExposure ?? 0.50;
      exposureRef.current = exposure; setAmbientExposure(exposure); setSavedExposure(exposure);
      setDirty(false);
      setPanel(null);
      setNotice('已保存到本机项目');
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '保存失败，请重试');
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function nextStep() {
    if ((dirty || !headId) && !(await save())) return;
    setPanel('complete');
  }

  function leaveEditor() { if (dirty) setPanel('exit'); else router.back(); }

  async function saveNamedDraft() {
    if (!draftName.trim()) { setError('请输入项目名称'); return; }
    if (!(await save())) return;
    try { await localStore.projects.updateMetadata(id, { name: draftName.trim() }); setNotice('草稿已保存到本机项目'); setPanel(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '项目命名失败'); }
  }

  async function saveGroup() {
    if (!groupName.trim()) { setError('请输入灯光组名称'); return; }
    if (!lights.length) { setError('请先添加灯光'); return; }
    try { const group = await savePhotoLightGroup(localStore, groupName, lights); setGroups((current) => [group, ...current]); setPanel(null); setNotice('灯光组已保存到本机'); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存灯光组失败'); }
  }

  function applyGroup(mode: 'replace' | 'append') {
    if (!selectedGroup) return;
    const additions = selectedGroup.lights.map((light, index) => ({ ...light, id: `photo-${light.kind}-${Date.now()}-${index}` }));
    setLights((current) => mode === 'replace' ? additions : [...current, ...additions]);
    setSelectedId(additions[0]?.id ?? null); setDirty(true); setPanel('manage');
    setNotice(mode === 'replace' ? '已替换当前灯光，记得保存项目' : '已追加灯光，记得保存项目');
  }

  function saveHexColor() {
    if (!selected || !/^#[0-9a-fA-F]{6}$/.test(hexInput)) { setError('请输入 6 位 HEX 颜色，例如 #FFD8A8'); return; }
    const rgb = [1, 3, 5].map((start) => parseInt(hexInput.slice(start, start + 2), 16) / 255) as unknown as RGB;
    updateLight({ rgb, colorTemperatureK: undefined }); setError(''); setPanel('adjust');
  }

  if (loading) return <ActivityIndicator style={{ marginTop: 40 }} color={ink} />;
  if (error && !headId && !lights.length) return <Text accessibilityRole="alert" style={{ padding: 24, color: '#B54B46' }}>{error}</Text>;

  return <>
    <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
    <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top }}>
      <View style={{ height: 60, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Pressable onPress={leaveEditor} accessibilityLabel="返回" style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: surface, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="chevron-back" size={20} color={ink} />
        </Pressable>
        <View style={{ flex: 1 }}>
          <Text style={{ color: ink, fontSize: 17, fontWeight: '800' }}>图片布光</Text>
          <Text style={{ color: muted, fontSize: 10, marginTop: 2 }}>{draftName} · {dirty ? '未保存' : '已存草稿'}</Text>
        </View>
        <Pressable onPress={() => setPanel('draft')} style={{ backgroundColor: surface, borderRadius: 19, paddingHorizontal: 13, paddingVertical: 10 }}>
          <Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>{saving ? '保存中' : '存草稿'}</Text>
        </Pressable>
        <Pressable onPress={() => { void nextStep(); }} style={{ backgroundColor: ink, borderRadius: 19, paddingHorizontal: 13, paddingVertical: 10 }}>
          <Text style={{ color: surface, fontSize: 11, fontWeight: '700' }}>下一步</Text>
        </Pressable>
      </View>

      <View style={{ marginHorizontal: 16, marginBottom: 10, height: 35, backgroundColor: '#E8EAE5', borderRadius: 19, padding: 3, flexDirection: 'row' }}>
        {([['original', '原片'], ['effect', '模拟光效']] as const).map(([mode, label]) =>
          <Pressable key={mode} onPress={() => setViewMode(mode)} accessibilityRole="tab" accessibilityState={{ selected: viewMode === mode }} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: viewMode === mode ? surface : 'transparent', borderRadius: 16 }}>
            <Text style={{ color: viewMode === mode ? ink : muted, fontSize: 11, fontWeight: viewMode === mode ? '700' : '500' }}>{label}</Text>
          </Pressable>)}
      </View>

      <View testID="photo-scene-appearance" style={{marginHorizontal: 16, marginBottom: 8, gap: 5}}>
        <View style={{flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between'}}>
          <Text style={{color: ink, fontSize: 11}}>环境亮度 {ambientExposure.toFixed(2)}</Text>
          <Pressable disabled={saving} onPress={() => {updateExposure(0.50); void preview.current?.completeExposure(0.50).catch(cause => setError(cause instanceof Error ? cause.message : String(cause)));}} accessibilityRole="button"><Text style={{color: muted, fontSize: 11}}>重置</Text></Pressable>
          <Pressable disabled={saving} onPress={() => setShowBulbs(value => !value)} accessibilityRole="button" accessibilityState={{selected: showBulbs}}><Text style={{color: ink, fontSize: 11}}>{showBulbs ? '隐藏灯体' : '显示灯体'}</Text></Pressable>
        </View>
        <Slider accessibilityLabel="环境亮度" minimumValue={0} maximumValue={1.20} step={0.05} value={ambientExposure} disabled={saving || loading} onValueChange={updateExposure} onSlidingComplete={value => {updateExposure(value); void preview.current?.completeExposure(exposureRef.current).catch(cause => setError(cause instanceof Error ? cause.message : String(cause)));}} minimumTrackTintColor={ink} thumbTintColor={ink} />
      </View>

      <View style={{flex: 1, minHeight: 250, marginHorizontal: 16, borderRadius: 19, overflow: 'hidden'}}>
        {focused ? <PhotoRelightPreview ref={preview} workspaceId={localStore.workspace.workspaceId} projectId={id} sourceAssetId={sourceAssetId} sourceUri={uri} lights={lights}
          activeLightId={selectedId} interactionMode={saving ? 'none' : interactionMode} renderMode={viewMode === 'original' ? 'camera' : 'relight'} ambientExposure={ambientExposure} showBulbs={showBulbs}
          onReadyChange={setPreviewReady} onLightsChange={value => {setLights(value); setDirty(true);}} /> : <View style={{flex: 1, backgroundColor: '#171D20'}} />}
        {viewMode !== 'original' ? <View style={{position: 'absolute', right: 12, top: 52, backgroundColor: '#F6F8F0F2', borderRadius: 21, padding: 5, alignItems: 'center', gap: 4}}>
          {(['area', 'point', 'spot'] as const).map(kind => <Pressable key={kind} onPress={() => addLight(kind)} accessibilityLabel={'添加' + kindLabel[kind]} style={{width: 32, height: 32, borderRadius: 16, backgroundColor: selected?.kind === kind ? lime : '#E8EDE3', alignItems: 'center', justifyContent: 'center'}}><Ionicons name={kindIcon[kind]} size={17} color={ink} /></Pressable>)}
          <Pressable onPress={() => setPanel('manage')} style={{paddingVertical: 5}}><Text style={{color: ink, fontSize: 9}}>管理</Text></Pressable>
          {selected && selected.kind !== 'point' ? <Pressable onPress={() => setInteractionMode(mode => mode === 'aim' ? 'light' : 'aim')} accessibilityLabel="切换选点瞄准" style={{padding: 5, borderRadius: 10, backgroundColor: interactionMode === 'aim' ? lime : 'transparent'}}><Ionicons name="locate-outline" size={19} color={ink} /><Text style={{color: ink, fontSize: 9}}>瞄准</Text></Pressable> : null}
        </View> : null}
        <View pointerEvents="none" style={{position: 'absolute', top: 50, left: 12, right: 60, backgroundColor: '#202A24B8', padding: 7, borderRadius: 9}}><Text style={{color: surface, fontSize: 10}}>{viewMode === 'original' ? '原片 · 切换补光后调整灯位' : interactionMode === 'aim' ? '点击照片上的目标，调整灯光朝向' : '照片补光 · 点击或拖动调整灯位'}</Text></View>
      </View>

      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <Text style={{ color: ink, fontWeight: '800', fontSize: 14 }}>当前布光</Text>
          <Pressable onPress={() => setPanel('groups')}><Text style={{ color: muted, fontSize: 11 }}>{enabledCount} / 8 启用 · 灯光组  ›</Text></Pressable>
        </View>
        <View style={{ backgroundColor: surface, borderRadius: 17, height: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' }}>
          <Pressable onPress={() => dirty ? setPanel('exit') : router.push('/source')} style={{ alignItems: 'center', width: 72 }}><Ionicons name="folder-outline" size={19} color={ink} /><Text style={{ color: muted, fontSize: 9, marginTop: 3 }}>更换素材</Text></Pressable>
          <Pressable onPress={() => setPanel('add')} accessibilityLabel="添加灯光" style={{ backgroundColor: lime, width: 42, height: 42, borderRadius: 21, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="add" size={24} color={ink} /></Pressable>
          <Pressable onPress={() => setViewMode(viewMode === 'original' ? 'effect' : 'original')} style={{ alignItems: 'center', width: 72 }}><Ionicons name="eye-outline" size={19} color={ink} /><Text style={{ color: muted, fontSize: 9, marginTop: 3 }}>{viewMode === 'original' ? '查看灯位' : '查看原片'}</Text></Pressable>
        </View>
        {notice ? <Text style={{ color: '#4E6D50', textAlign: 'center', fontSize: 11, marginTop: 7 }}>{notice}</Text> : null}
        {error ? <Text accessibilityRole="alert" style={{ color: '#B54B46', textAlign: 'center', fontSize: 11, marginTop: 7 }}>{error}</Text> : null}
      </View>

      {panel ? <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, justifyContent: 'flex-end', backgroundColor: '#17211A66' }}>
        <Pressable onPress={() => setPanel(null)} style={{ flex: 1 }} accessibilityLabel="关闭面板" />
        <View style={{ backgroundColor: paper, borderTopLeftRadius: 23, borderTopRightRadius: 23, padding: 18, paddingBottom: Math.max(insets.bottom, 18), maxHeight: '72%' }}>
          <View style={{ width: 32, height: 4, borderRadius: 2, backgroundColor: '#CED4C9', alignSelf: 'center', marginBottom: 14 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 15 }}>
            <Text style={{ color: ink, fontSize: 18, fontWeight: '800', flex: 1 }}>{({ add: '添加灯光', presets: '参数预设', adjust: selected ? kindLabel[selected.kind] + ' · 调光' : '调光面板', manage: '灯光管理', groups: '添加灯光组', groupDetail: selectedGroup?.name ?? '灯光组', saveGroup: '存为灯光组', position: '灯位与朝向', color: '灯光颜色', area: selected?.kind === 'spot' ? '聚光灯 · 专属参数' : '面光源 · 专属参数', draft: '存为草稿', complete: '完成当前布光', exit: '保存后再离开？' } as Record<Exclude<Panel, null>, string>)[panel]}</Text>
            <Pressable onPress={() => setPanel(null)}><Text style={{ color: muted, fontSize: 12 }}>收起</Text></Pressable>
          </View>
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{paddingBottom: 6}}>
          {panel === 'add' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>为画面增加一盏合适的光</Text>
            <View style={{ flexDirection: 'row', gap: 9 }}>{(['point', 'area', 'spot'] as const).map((kind) => <Pressable key={kind} onPress={() => addLight(kind)} style={{ flex: 1, backgroundColor: surface, borderRadius: 15, paddingVertical: 17, alignItems: 'center', gap: 9 }}><Ionicons name={kindIcon[kind]} size={25} color={ink} /><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>{kindLabel[kind]}</Text></Pressable>)}</View>
          </> : null}
          {panel === 'presets' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>选择起点，也可以稍后手动调节</Text>
            {[{ name: '柔光口播', hint: '自然提亮面部', rgb: warm, intensity: 0.8 }, { name: '夜间暖光', hint: '温暖、氛围感', rgb: warm, intensity: 0.6 }, { name: '冷调轮廓', hint: '突出人物边缘', rgb: cool, intensity: 0.5 }].map((preset) =>
              <Pressable key={preset.name} onPress={() => { updateLight({ rgb: preset.rgb, intensity: preset.intensity, colorTemperatureK: undefined }); setPanel('adjust'); }} style={{ backgroundColor: surface, borderRadius: 13, padding: 13, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }}><View style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: colorHex(preset.rgb), alignItems: 'center', justifyContent: 'center' }}><Ionicons name="sunny" size={17} color={ink} /></View><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '700' }}>{preset.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{preset.hint}</Text></View><Ionicons name="chevron-forward" size={16} color={muted} /></Pressable>)}
            <Pressable onPress={() => setPanel('adjust')} style={{ backgroundColor: ink, borderRadius: 15, padding: 13, alignItems: 'center', marginTop: 4 }}><Text style={{ color: surface, fontWeight: '700' }}>手动调整</Text></Pressable>
          </> : null}
          {panel === 'adjust' && selected ? <>
            <View style={{ flexDirection: 'row', gap: 7, marginBottom: 16 }}>
              <Pressable onPress={() => setPanel('adjust')} style={{ flex: 1, backgroundColor: ink, padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: surface, fontSize: 12 }}>灯光属性</Text></Pressable>
              <Pressable onPress={() => updateLight({ rgb: selected.rgb === warm ? cool : warm, colorTemperatureK: undefined })} style={{ flex: 1, backgroundColor: '#E6EAE3', padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: ink, fontSize: 12 }}>切换颜色</Text></Pressable>
            </View>
            <Control label="亮度" value={selected.intensity} min={0} max={4} display={Math.round(selected.intensity * 100) + '%'} onChange={(intensity) => updateLight({ intensity })} />
            <Control label={selected.colorTemperatureK === undefined ? '色温（当前 RGB）' : '色温'} value={selected.colorTemperatureK ?? 4500} min={2700} max={8000} display={`${Math.round(selected.colorTemperatureK ?? 4500)} K`} onChange={(colorTemperatureK) => updateLight({colorTemperatureK: Math.round(colorTemperatureK)})} />
            <Control label="前后距离 / 原图短边" value={selected.zPreview} min={0.2} max={2} display={selected.zPreview.toFixed(1)} onChange={(zPreview) => updateLight({ zPreview })} />
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}><View style={{flex: 1, flexDirection: 'row', alignItems: 'center', gap: 7}}><View style={{width: 19, height: 19, borderRadius: 10, borderWidth: 1, borderColor: '#CCD2C8', backgroundColor: photoLightColorHex(selected)}} /><Text style={{ color: ink, fontSize: 12 }}>灯光颜色{selected.colorTemperatureK === undefined ? ' · RGB' : ` · ${selected.colorTemperatureK} K`}</Text></View>{([warm, [1, 1, 1] as RGB, cool] as RGB[]).map((rgb, index) => <Pressable key={index} onPress={() => updateLight({ rgb, colorTemperatureK: undefined })} style={{ width: 27, height: 27, borderRadius: 14, marginLeft: 10, backgroundColor: colorHex(rgb), borderWidth: photoLightColorHex(selected) === colorHex(rgb) ? 3 : 1, borderColor: photoLightColorHex(selected) === colorHex(rgb) ? lime : '#CCD2C8' }} />)}</View>
            <View style={{ flexDirection: 'row', gap: 8 }}><Pressable onPress={() => { setLights(savedLights); exposureRef.current = savedExposure; setAmbientExposure(savedExposure); setSelectedId(savedLights[0]?.id ?? null); setDirty(false); setPanel(null); }} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink }}>取消</Text></Pressable><Pressable disabled={!previewReady || saving} onPress={() => { void save(); }} style={{ flex: 2, backgroundColor: lime, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '800' }}>保存更改</Text></Pressable></View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginTop: 14 }}>
              <Pressable onPress={() => setPanel('position')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>灯位与朝向  →</Text></Pressable>
              <Pressable onPress={() => { setHexInput(photoLightColorHex(selected)); setPanel('color'); }}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>更多颜色  →</Text></Pressable>
              {selected.kind !== 'point' ? <Pressable onPress={() => setPanel('area')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>{selected.kind === 'area' ? '面光参数  →' : '聚光参数  →'}</Text></Pressable> : null}
            </View>
          </> : null}
          {panel === 'manage' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 10 }}>{lights.length} 盏灯 · {enabledCount} / 8 启用 · 点击进入调光</Text>
            {requiresSelection ? <Text accessibilityRole="alert" style={{color: '#B54B46', fontSize: 12, marginBottom: 10}}>此旧方案启用了 {enabledCount} 盏灯。请自行关闭部分灯光，保留最多 8 盏后预览和保存；所有灯光均会保留。</Text> : null}
            <View>{lights.map((light, index) => <Pressable key={light.id} onPress={() => { setSelectedId(light.id); setPanel('adjust'); }} style={{ backgroundColor: surface, borderRadius: 12, padding: 12, marginBottom: 7, flexDirection: 'row', alignItems: 'center', gap: 9 }}><View style={{ backgroundColor: photoLightColorHex(light), width: 33, height: 33, borderRadius: 9, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={kindIcon[light.kind]} size={19} color={ink} /></View><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>{index === 0 ? '主光' : '辅光'} · {kindLabel[light.kind]}</Text><Text style={{ color: muted, fontSize: 10, marginTop: 2 }}>亮度 {Math.round(light.intensity * 100)}%</Text></View><Pressable onPress={(event) => {event.stopPropagation(); toggleLight(light);}} accessibilityLabel={light.enabled === false ? '启用灯光' : '关闭灯光'} style={{padding: 7}}><Ionicons name={light.enabled === false ? 'eye-off-outline' : 'eye-outline'} size={19} color={light.enabled === false ? muted : ink} /></Pressable><Pressable onPress={(event) => { event.stopPropagation(); setLights((current) => current.filter((item) => item.id !== light.id)); if (selectedId === light.id) setSelectedId(lights[index + 1]?.id ?? lights[index - 1]?.id ?? null); setDirty(true); }} accessibilityLabel="移除灯光"><Ionicons name="trash-outline" size={18} color={muted} /></Pressable></Pressable>)}</View>
            {history.length ? <>
              <Text style={{color: ink, fontSize: 12, fontWeight: '700', marginTop: 12, marginBottom: 7}}>历史版本</Text>
              {history.slice(0, 20).map((revision, index) => <Pressable key={revision.revisionId} onPress={() => {const restored = lightFromRevision(revision); const exposure = revision.ambientExposure ?? 0.50; exposureRef.current = exposure; setAmbientExposure(exposure); setLights(restored); setSelectedId(restored[0]?.id ?? null); setDirty(true); setPanel(restored.filter(light => light.enabled !== false).length > 8 ? 'manage' : null); setNotice('已载入历史版本，保存后会创建新版本');}} style={{padding: 10, borderRadius: 10, backgroundColor: surface, marginBottom: 5}}><Text style={{color: ink, fontSize: 11}}>{index === 0 ? '最近保存' : `版本 ${history.length - index}`} · {revision.lights.length} 盏灯 · {new Date(revision.createdAt).toLocaleString()}</Text></Pressable>)}
            </> : null}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <Pressable onPress={() => setPanel('groups')} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>选择灯光组</Text></Pressable>
              <Pressable onPress={() => { setGroupName('我的灯光组'); setPanel('saveGroup'); }} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>存为灯光组</Text></Pressable>
            </View>
            <Pressable onPress={() => { void save(); }} disabled={!dirty || saving || !previewReady || requiresSelection} style={{ backgroundColor: lime, borderRadius: 14, padding: 13, alignItems: 'center', marginTop: 11, opacity: dirty ? 1 : 0.5 }}><Text style={{ color: ink, fontWeight: '800' }}>保存布光方案</Text></Pressable>
          </> : null}
          {panel === 'groups' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 10 }}>选择一组灯光，预览后应用到当前照片</Text>
            <View>{groups.map((group) => <Pressable key={group.id} onPress={() => { setSelectedGroup(group); setPanel('groupDetail'); }} style={{ backgroundColor: surface, borderRadius: 13, marginBottom: 8, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}><Ionicons name="sunny-outline" size={21} color={ink} /><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '800' }}>{group.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{group.lights.length} 盏灯 · {group.id.startsWith('builtin-') ? '推荐' : '本机保存'}</Text></View><Ionicons name="chevron-forward" size={16} color={muted} /></Pressable>)}</View>
            <SheetButton title="新建灯光组" onPress={() => setPanel('saveGroup')} />
          </> : null}
          {panel === 'groupDetail' && selectedGroup ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 12 }}>灯光配置预览 · {selectedGroup.lights.length} 盏灯</Text>
            {selectedGroup.lights.map((light, index) => <View key={light.id} style={{ backgroundColor: surface, borderRadius: 12, padding: 12, marginBottom: 7, flexDirection: 'row', justifyContent: 'space-between' }}><Text style={{ color: ink, fontSize: 12 }}>{index + 1}. {kindLabel[light.kind]}</Text><Text style={{ color: muted, fontSize: 11 }}>亮度 {Math.round(light.intensity * 100)}%</Text></View>)}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 13 }}><SheetButton title="替换当前灯光" onPress={() => applyGroup('replace')} secondary /><SheetButton title="追加到当前场景" onPress={() => applyGroup('append')} /></View>
          </> : null}
          {panel === 'saveGroup' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 12 }}>保存当前灯光配置，之后可在照片项目中复用。</Text>
            <TextInput value={groupName} onChangeText={setGroupName} placeholder="灯光组名称" maxLength={40} style={{ backgroundColor: surface, color: ink, borderRadius: 13, padding: 13, fontSize: 14, marginBottom: 8 }} />
            <Text style={{ color: muted, fontSize: 11, marginBottom: 16 }}>{lights.length} 盏灯 · 照片相对灯位 · 保存在此设备</Text>
            <SheetButton title="保存灯光组" onPress={() => { void saveGroup(); }} />
          </> : null}
          {panel === 'position' && selected ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 14 }}>拖动画面上的灯位，或在这里精确调整位置。</Text>
            <Control label="水平位置" value={selected.u} min={0} max={1} display={`${Math.round(selected.u * 100)}%`} onChange={(u) => updateLight({ u })} />
            <Control label="高度" value={selected.v} min={0} max={1} display={`${Math.round((1 - selected.v) * 100)}%`} onChange={(v) => updateLight({ v })} />
            <Control label="前后距离 / 原图短边" value={selected.zPreview} min={0.2} max={2} display={selected.zPreview.toFixed(1)} onChange={(zPreview) => updateLight({ zPreview })} />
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
            <SheetButton title="保存颜色" onPress={saveHexColor} />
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
            <SheetButton title={saving ? '保存中…' : '保存草稿'} onPress={() => { void saveNamedDraft(); }} />
          </> : null}
          {panel === 'complete' ? <>
            <Text style={{ color: ink, fontSize: 15, fontWeight: '700', marginBottom: 4 }}>当前照片布光已保存</Text>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 15 }}>{lights.length} 盏灯 · 可继续编辑或选择导出</Text>
            <SheetButton title="保存项目" onPress={() => setPanel('draft')} secondary />
            <SheetButton title="导出效果图片" onPress={() => { setPanel(null); router.push({ pathname: '/export/[id]', params: { id, type: 'image' } }); }} />
            <SheetButton title="导出灯光信息" onPress={() => { setPanel(null); router.push({ pathname: '/export/[id]', params: { id, type: 'lights' } }); }} secondary />
            <Pressable onPress={() => setPanel(null)} style={{ alignItems: 'center', padding: 12 }}><Text style={{ color: muted, fontSize: 12 }}>继续编辑</Text></Pressable>
          </> : null}
          {panel === 'exit' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 16 }}>当前布光有未保存的更改。</Text>
            <SheetButton title="保存并离开" onPress={() => { void save().then((ok) => { if (ok) router.back(); }); }} />
            <SheetButton title="继续编辑" onPress={() => setPanel(null)} secondary />
            <Pressable onPress={() => router.back()} style={{ alignItems: 'center', padding: 12 }}><Text style={{ color: '#A35338', fontSize: 12 }}>不保存并离开</Text></Pressable>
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
  return <View style={{ marginBottom: 14 }}><View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}><Text style={{ color: ink, fontSize: 12 }}>{label}</Text><Text style={{ color: ink, fontSize: 15 }}>{display}</Text></View><Slider accessible accessibilityRole="adjustable" accessibilityValue={{min, max, now: value, text: display}} accessibilityLabel={label} minimumValue={min} maximumValue={max} value={value} onValueChange={onChange} onSlidingComplete={onChange} minimumTrackTintColor={lime} maximumTrackTintColor="#D8DED4" thumbTintColor={ink} /></View>;
}

function SheetButton({ title, onPress, secondary = false }: { title: string; onPress(): void; secondary?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1, minHeight: 43, backgroundColor: secondary ? surface : lime, borderRadius: 14, marginTop: 8, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink, fontSize: 12, fontWeight: '800' }}>{title}</Text></Pressable>;
}
