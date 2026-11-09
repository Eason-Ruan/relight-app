import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import type { LightingRevisionDTO, LocalStore } from '@relight/mobile';
import { Image as ExpoImage } from 'expo-image';
import { Stack, router } from 'expo-router';
import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { listPhotoLightGroups, savePhotoLightGroup, type PhotoLight, type PhotoLightGroup } from './photo-light-groups';

type RGB = readonly [number, number, number];
type LightKind = 'area' | 'point' | 'spot';
type LightDraft = PhotoLight;
type Panel = 'add' | 'presets' | 'adjust' | 'manage' | 'groups' | 'groupDetail' | 'saveGroup' | 'position' | 'color' | 'area' | 'draft' | 'complete' | 'exit' | null;
type ViewMode = 'original' | 'effect' | 'reference';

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

function lightFromRevision(revision: LightingRevisionDTO): LightDraft[] {
  return revision.lights.filter((light) => light.space === 'imageUV').map((light, index) => {
    if (light.space !== 'imageUV') throw new Error('灯光数据不正确');
    const kind: LightKind = light.lightId.includes('-point-') ? 'point' : light.lightId.includes('-spot-') ? 'spot' : 'area';
    return { id: light.lightId, kind, u: light.pose.u, v: light.pose.v, zPreview: light.pose.zPreview, intensity: light.intensityScale, rgb: light.colorLinearRGB };
  });
}

function newLight(kind: LightKind, index: number): LightDraft {
  const positions = [{ u: 0.27, v: 0.27 }, { u: 0.73, v: 0.36 }, { u: 0.5, v: 0.7 }];
  const position = positions[index % positions.length];
  return { id: 'photo-' + kind + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8), kind, ...position, zPreview: 1, intensity: kind === 'area' ? 0.65 : 0.4, rgb: warm };
}

export function PhotoEditorScreen({ id, uri, localStore, history, revisionId }: {
  id: string;
  uri: string;
  localStore: LocalStore;
  history: readonly LightingRevisionDTO[];
  revisionId?: string;
}) {
  const insets = useSafeAreaInsets();
  const [aspect, setAspect] = useState(3 / 4);
  const [stage, setStage] = useState({ width: 1, height: 1 });
  const [lights, setLights] = useState<LightDraft[]>([]);
  const [savedLights, setSavedLights] = useState<LightDraft[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [headId, setHeadId] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [viewMode, setViewMode] = useState<ViewMode>('effect');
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
  const [areaSize, setAreaSize] = useState(0.8);
  const [softness, setSoftness] = useState(0.65);

  useEffect(() => { void listPhotoLightGroups(localStore.workspace.workspaceId).then(setGroups).catch(() => {}); }, [localStore]);

  useEffect(() => {
    let active = true;
    void Image.getSize(uri).then(({ width, height }) => {
      if (active && width > 0 && height > 0) setAspect(width / height);
    }).catch(() => {});
    return () => { active = false; };
  }, [uri]);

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
        setSavedLights(loaded);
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
  const photoRect = useMemo(() => {
    const width = Math.min(stage.width, stage.height * aspect);
    const height = width / aspect;
    return { width, height };
  }, [stage, aspect]);

  function updateLight(patch: Partial<LightDraft>) {
    if (!selectedId) return;
    setLights((current) => current.map((light) => light.id === selectedId ? { ...light, ...patch } : light));
    setDirty(true);
    setNotice('');
  }

  function addLight(kind: LightKind) {
    const light = newLight(kind, lights.length);
    setLights((current) => [...current, light]);
    setSelectedId(light.id);
    setDirty(true);
    setPanel('presets');
    setViewMode('effect');
    setNotice('');
  }

  async function save(): Promise<boolean> {
    if (saving) return false;
    setSaving(true);
    setError('');
    try {
      const project = await localStore.projects.get(id);
      if ((project.headRevisionId ?? null) !== headId) throw new Error('项目已在其他位置更新，请返回项目列表后重新打开。');
      const nextId = await localStore.projects.commitRevision(id, headId, {
        schemaVersion: 1,
        lights: lights.map((light) => ({
          lightId: light.id,
          space: 'imageUV' as const,
          pose: { u: light.u, v: light.v, zPreview: light.zPreview, orientationQuat: [0, 0, 0, 1] as const },
          colorMode: 'rgb' as const,
          colorInputRGB: light.rgb,
          colorLinearRGB: light.rgb,
          colorTransformVersion: 'linear-srgb-v1',
          intensityScale: light.intensity,
        })),
      });
      setHeadId(nextId);
      setSavedLights(lights);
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
    if (dirty && !(await save())) return;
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
    try { const group = await savePhotoLightGroup(localStore.workspace.workspaceId, groupName, lights); setGroups((current) => [group, ...current]); setPanel(null); setNotice('灯光组已保存到本机'); setError(''); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '保存灯光组失败'); }
  }

  function applyGroup(mode: 'replace' | 'append') {
    if (!selectedGroup) return;
    const additions = selectedGroup.lights.map((light, index) => ({ ...light, id: `photo-${light.kind}-${Date.now()}-${index}` }));
    setLights((current) => mode === 'replace' ? additions : [...current, ...additions]);
    setSelectedId(additions[0]?.id ?? null); setDirty(true); setPanel(null);
    setNotice(mode === 'replace' ? '已替换当前灯光，记得保存项目' : '已追加灯光，记得保存项目');
  }

  function saveHexColor() {
    if (!selected || !/^#[0-9a-fA-F]{6}$/.test(hexInput)) { setError('请输入 6 位 HEX 颜色，例如 #FFD8A8'); return; }
    const rgb = [1, 3, 5].map((start) => parseInt(hexInput.slice(start, start + 2), 16) / 255) as unknown as RGB;
    updateLight({ rgb }); setError(''); setPanel('adjust');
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
          <Text style={{ color: muted, fontSize: 10, marginTop: 2 }}>人像练习 · {dirty ? '未保存' : '已存草稿'}</Text>
        </View>
        <Pressable onPress={() => setPanel('draft')} style={{ backgroundColor: surface, borderRadius: 19, paddingHorizontal: 13, paddingVertical: 10 }}>
          <Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>{saving ? '保存中' : '存草稿'}</Text>
        </Pressable>
        <Pressable onPress={() => { void nextStep(); }} style={{ backgroundColor: ink, borderRadius: 19, paddingHorizontal: 13, paddingVertical: 10 }}>
          <Text style={{ color: surface, fontSize: 11, fontWeight: '700' }}>下一步</Text>
        </Pressable>
      </View>

      <View style={{ marginHorizontal: 16, marginBottom: 10, height: 35, backgroundColor: '#E8EAE5', borderRadius: 19, padding: 3, flexDirection: 'row' }}>
        {([['original', '原片'], ['effect', '模拟光效'], ['reference', '灯位参考']] as const).map(([mode, label]) =>
          <Pressable key={mode} onPress={() => setViewMode(mode)} accessibilityRole="tab" accessibilityState={{ selected: viewMode === mode }} style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: viewMode === mode ? surface : 'transparent', borderRadius: 16 }}>
            <Text style={{ color: viewMode === mode ? ink : muted, fontSize: 11, fontWeight: viewMode === mode ? '700' : '500' }}>{label}</Text>
          </Pressable>)}
      </View>

      <View onLayout={(event) => setStage({ width: event.nativeEvent.layout.width, height: event.nativeEvent.layout.height })} style={{ flex: 1, minHeight: 250, marginHorizontal: 16, borderRadius: 19, backgroundColor: '#22231F', overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
        <Pressable onPress={(event) => {
          if (viewMode === 'original') return;
          if (!selectedId) { setPanel('add'); return; }
          updateLight({ u: clamp(event.nativeEvent.locationX / photoRect.width, 0, 1), v: clamp(event.nativeEvent.locationY / photoRect.height, 0, 1) });
        }} accessibilityLabel="照片预览，点击调整当前灯光位置" style={{ width: photoRect.width, height: photoRect.height }}>
          <ExpoImage source={uri} style={{ width: photoRect.width, height: photoRect.height }} contentFit="cover" cachePolicy="none" />
          {viewMode !== 'original' && lights.map((light, index) =>
            <Pressable key={light.id} onPress={(event) => { event.stopPropagation(); setSelectedId(light.id); setPanel('adjust'); }} accessibilityLabel={'选择' + kindLabel[light.kind] + (index + 1)} style={{ position: 'absolute', left: light.u * photoRect.width - 11, top: light.v * photoRect.height - 11, width: 22, height: 22, borderRadius: 11, backgroundColor: selectedId === light.id ? lime : surface, alignItems: 'center', justifyContent: 'center' }}>
              <Text style={{ fontSize: 10, fontWeight: '800', color: ink }}>{index + 1}</Text>
            </Pressable>)}
        </Pressable>
        <View pointerEvents="none" style={{ position: 'absolute', left: 12, top: 12, backgroundColor: '#27342BB8', borderRadius: 13, paddingHorizontal: 10, paddingVertical: 6 }}>
          <Text style={{ color: surface, fontSize: 10 }}>{viewMode === 'original' ? '原片' : viewMode === 'reference' ? '灯位示意' : '模拟光效待接入 · 灯位示意'}</Text>
        </View>
        {viewMode !== 'original' ? <View style={{ position: 'absolute', right: 12, top: 46, backgroundColor: '#F6F8F0F2', borderRadius: 21, padding: 5, alignItems: 'center', gap: 4 }}>
          {(['area', 'point', 'spot'] as const).map((kind) => <Pressable key={kind} onPress={() => addLight(kind)} accessibilityLabel={'添加' + kindLabel[kind]} style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: selected?.kind === kind ? lime : '#E8EDE3', alignItems: 'center', justifyContent: 'center' }}><Ionicons name={kindIcon[kind]} size={17} color={ink} /></Pressable>)}
          <Pressable onPress={() => setPanel('manage')} style={{ paddingVertical: 5 }}><Text style={{ color: ink, fontSize: 9 }}>管理</Text></Pressable>
        </View> : null}
        {viewMode === 'reference' ? <View pointerEvents="none" style={{ position: 'absolute', left: 12, bottom: 12, right: 12, backgroundColor: '#202A24D9', borderRadius: 11, padding: 10 }}><Text style={{ color: surface, fontSize: 11 }}>灯位为照片上的相对位置，摆灯时请参考方向和高低。</Text></View> : null}
        <View pointerEvents="none" style={{ position: 'absolute', right: 12, bottom: 12, backgroundColor: '#202A24A8', borderRadius: 10, paddingHorizontal: 8, paddingVertical: 5 }}><Text style={{ color: surface, fontSize: 9 }}>01 / 01</Text></View>
      </View>

      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: Math.max(insets.bottom, 12) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
          <Text style={{ color: ink, fontWeight: '800', fontSize: 14 }}>当前布光</Text>
          <Pressable onPress={() => setPanel('groups')}><Text style={{ color: muted, fontSize: 11 }}>{lights.length} 盏灯 · 灯光组  ›</Text></Pressable>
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
            <Text style={{ color: ink, fontSize: 18, fontWeight: '800', flex: 1 }}>{({ add: '添加灯光', presets: '参数预设', adjust: selected ? kindLabel[selected.kind] + ' · 调光' : '调光面板', manage: '灯光管理', groups: '添加灯光组', groupDetail: selectedGroup?.name ?? '灯光组', saveGroup: '存为灯光组', position: '灯位与朝向', color: '灯光颜色', area: '面光源 · 专属参数', draft: '存为草稿', complete: '完成当前布光', exit: '保存后再离开？' } as Record<Exclude<Panel, null>, string>)[panel]}</Text>
            <Pressable onPress={() => setPanel(null)}><Text style={{ color: muted, fontSize: 12 }}>收起</Text></Pressable>
          </View>
          {panel === 'add' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>为画面增加一盏合适的光</Text>
            <View style={{ flexDirection: 'row', gap: 9 }}>{(['point', 'area', 'spot'] as const).map((kind) => <Pressable key={kind} onPress={() => addLight(kind)} style={{ flex: 1, backgroundColor: surface, borderRadius: 15, paddingVertical: 17, alignItems: 'center', gap: 9 }}><Ionicons name={kindIcon[kind]} size={25} color={ink} /><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>{kindLabel[kind]}</Text></Pressable>)}</View>
          </> : null}
          {panel === 'presets' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>选择起点，也可以稍后手动调节</Text>
            {[{ name: '柔光口播', hint: '自然提亮面部', rgb: warm, intensity: 0.8 }, { name: '夜间暖光', hint: '温暖、氛围感', rgb: warm, intensity: 0.6 }, { name: '冷调轮廓', hint: '突出人物边缘', rgb: cool, intensity: 0.5 }].map((preset) =>
              <Pressable key={preset.name} onPress={() => { updateLight({ rgb: preset.rgb, intensity: preset.intensity }); setPanel('adjust'); }} style={{ backgroundColor: surface, borderRadius: 13, padding: 13, marginBottom: 8, flexDirection: 'row', alignItems: 'center', gap: 12 }}><View style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: colorHex(preset.rgb), alignItems: 'center', justifyContent: 'center' }}><Ionicons name="sunny" size={17} color={ink} /></View><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '700' }}>{preset.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{preset.hint}</Text></View><Ionicons name="chevron-forward" size={16} color={muted} /></Pressable>)}
            <Pressable onPress={() => setPanel('adjust')} style={{ backgroundColor: ink, borderRadius: 15, padding: 13, alignItems: 'center', marginTop: 4 }}><Text style={{ color: surface, fontWeight: '700' }}>手动调整</Text></Pressable>
          </> : null}
          {panel === 'adjust' && selected ? <>
            <View style={{ flexDirection: 'row', gap: 7, marginBottom: 16 }}>
              <Pressable onPress={() => setPanel('adjust')} style={{ flex: 1, backgroundColor: ink, padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: surface, fontSize: 12 }}>灯光属性</Text></Pressable>
              <Pressable onPress={() => updateLight({ rgb: selected.rgb === warm ? cool : warm })} style={{ flex: 1, backgroundColor: '#E6EAE3', padding: 9, borderRadius: 15, alignItems: 'center' }}><Text style={{ color: ink, fontSize: 12 }}>切换颜色</Text></Pressable>
            </View>
            <Control label="亮度" value={selected.intensity} min={0} max={2} display={Math.round(selected.intensity * 100) + '%'} onChange={(intensity) => updateLight({ intensity })} />
            <Control label="色温" value={Math.round(clamp(2700 + (selected.rgb[2] - 0.45) / 0.55 * 5300, 2700, 8000))} min={2700} max={8000} display={`${Math.round(clamp(2700 + (selected.rgb[2] - 0.45) / 0.55 * 5300, 2700, 8000))} K`} onChange={(kelvin) => { const factor = (kelvin - 2700) / 5300; updateLight({ rgb: [1 - factor * 0.37, 0.75 + factor * 0.02, 0.45 + factor * 0.55] }); }} />
            <Control label="灯位距离" value={selected.zPreview} min={0.2} max={2} display={selected.zPreview.toFixed(1)} onChange={(zPreview) => updateLight({ zPreview })} />
            <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}><Text style={{ color: ink, fontSize: 12, flex: 1 }}>灯光颜色</Text>{([warm, [1, 1, 1] as RGB, cool] as RGB[]).map((rgb, index) => <Pressable key={index} onPress={() => updateLight({ rgb })} style={{ width: 27, height: 27, borderRadius: 14, marginLeft: 10, backgroundColor: colorHex(rgb), borderWidth: colorHex(selected.rgb) === colorHex(rgb) ? 3 : 1, borderColor: colorHex(selected.rgb) === colorHex(rgb) ? lime : '#CCD2C8' }} />)}</View>
            <View style={{ flexDirection: 'row', gap: 8 }}><Pressable onPress={() => { setLights(savedLights); setSelectedId(savedLights[0]?.id ?? null); setDirty(false); setPanel(null); }} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink }}>取消</Text></Pressable><Pressable onPress={() => { void save(); }} style={{ flex: 2, backgroundColor: lime, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '800' }}>保存更改</Text></Pressable></View>
            <View style={{ flexDirection: 'row', justifyContent: 'space-around', marginTop: 14 }}>
              <Pressable onPress={() => setPanel('position')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>灯位与朝向  →</Text></Pressable>
              <Pressable onPress={() => { setHexInput(colorHex(selected.rgb)); setPanel('color'); }}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>更多颜色  →</Text></Pressable>
              {selected.kind === 'area' ? <Pressable onPress={() => setPanel('area')}><Text style={{ color: ink, fontSize: 11, fontWeight: '700' }}>面光参数  →</Text></Pressable> : null}
            </View>
          </> : null}
          {panel === 'manage' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 10 }}>{lights.length} 盏灯 · 点击进入调光</Text>
            <ScrollView style={{ maxHeight: 260 }}>{lights.map((light, index) => <Pressable key={light.id} onPress={() => { setSelectedId(light.id); setPanel('adjust'); }} style={{ backgroundColor: surface, borderRadius: 12, padding: 12, marginBottom: 7, flexDirection: 'row', alignItems: 'center', gap: 9 }}><View style={{ backgroundColor: '#E8EDE3', width: 33, height: 33, borderRadius: 9, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={kindIcon[light.kind]} size={19} color={ink} /></View><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>{index === 0 ? '主光' : '辅光'} · {kindLabel[light.kind]}</Text><Text style={{ color: muted, fontSize: 10, marginTop: 2 }}>亮度 {Math.round(light.intensity * 100)}%</Text></View><Pressable onPress={(event) => { event.stopPropagation(); setLights((current) => current.filter((item) => item.id !== light.id)); if (selectedId === light.id) setSelectedId(null); setDirty(true); }} accessibilityLabel="移除灯光"><Ionicons name="trash-outline" size={18} color={muted} /></Pressable></Pressable>)}</ScrollView>
            {history.length ? <Pressable onPress={() => { const restored = lightFromRevision(history[0]); setLights(restored); setSelectedId(restored[0]?.id ?? null); setDirty(true); setPanel(null); setNotice('已载入历史版本，保存后会创建新版本'); }} style={{ alignItems: 'center', paddingTop: 9 }}><Text style={{ color: muted, fontSize: 11 }}>载入最近保存版本</Text></Pressable> : null}
            <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
              <Pressable onPress={() => setPanel('groups')} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>选择灯光组</Text></Pressable>
              <Pressable onPress={() => { setGroupName('我的灯光组'); setPanel('saveGroup'); }} style={{ flex: 1, backgroundColor: surface, borderRadius: 14, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '700', fontSize: 12 }}>存为灯光组</Text></Pressable>
            </View>
            <Pressable onPress={() => { void save(); }} disabled={!dirty || saving} style={{ backgroundColor: lime, borderRadius: 14, padding: 13, alignItems: 'center', marginTop: 11, opacity: dirty ? 1 : 0.5 }}><Text style={{ color: ink, fontWeight: '800' }}>保存布光方案</Text></Pressable>
          </> : null}
          {panel === 'groups' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 10 }}>选择一组灯光，预览后应用到当前照片</Text>
            <ScrollView style={{ maxHeight: 280 }}>{groups.map((group) => <Pressable key={group.id} onPress={() => { setSelectedGroup(group); setPanel('groupDetail'); }} style={{ backgroundColor: surface, borderRadius: 13, marginBottom: 8, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}><Ionicons name="sunny-outline" size={21} color={ink} /><View style={{ flex: 1 }}><Text style={{ color: ink, fontWeight: '800' }}>{group.name}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{group.lights.length} 盏灯 · {group.id.startsWith('builtin-') ? '推荐' : '本机保存'}</Text></View><Ionicons name="chevron-forward" size={16} color={muted} /></Pressable>)}</ScrollView>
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
            <Control label="距离" value={selected.zPreview} min={0.2} max={2} display={selected.zPreview.toFixed(1)} onChange={(zPreview) => updateLight({ zPreview })} />
            <SheetButton title="完成" onPress={() => setPanel('adjust')} />
          </> : null}
          {panel === 'color' && selected ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>选择常用灯光色，或输入 HEX 颜色</Text>
            <View style={{ flexDirection: 'row', gap: 12, marginBottom: 16 }}>{(['#FFCD9A', '#FFE8C1', '#FFFFFF', '#A9C8F5', '#D8B8E7', '#DDFB73'] as const).map((hex) => <Pressable key={hex} onPress={() => setHexInput(hex)} style={{ flex: 1, aspectRatio: 1, backgroundColor: hex, borderRadius: 30, borderWidth: hexInput === hex ? 3 : 1, borderColor: hexInput === hex ? ink : '#D8DED4' }} />)}</View>
            <TextInput value={hexInput} onChangeText={setHexInput} autoCapitalize="characters" maxLength={7} placeholder="#FFD8A8" style={{ backgroundColor: surface, color: ink, borderRadius: 13, padding: 13, marginBottom: 15 }} />
            <SheetButton title="保存颜色" onPress={saveHexColor} />
          </> : null}
          {panel === 'area' ? <>
            <Text style={{ color: muted, fontSize: 12, marginBottom: 13 }}>尺寸与柔和度将在渲染引擎接入后影响实际光效。</Text>
            <Control label="光源尺寸" value={areaSize} min={0} max={1} display={`${Math.round(areaSize * 100)}%`} onChange={setAreaSize} />
            <Control label="柔和度" value={softness} min={0} max={1} display={`${Math.round(softness * 100)}%`} onChange={setSoftness} />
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
        </View>
      </View> : null}
    </View>
  </>;
}

function Control({ label, value, min, max, display, onChange }: { label: string; value: number; min: number; max: number; display: string; onChange(value: number): void }) {
  return <View style={{ marginBottom: 14 }}><View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 4 }}><Text style={{ color: ink, fontSize: 12 }}>{label}</Text><Text style={{ color: ink, fontSize: 15 }}>{display}</Text></View><Slider minimumValue={min} maximumValue={max} value={value} onValueChange={onChange} minimumTrackTintColor={lime} maximumTrackTintColor="#D8DED4" thumbTintColor={ink} /></View>;
}

function SheetButton({ title, onPress, secondary = false }: { title: string; onPress(): void; secondary?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={{ flex: 1, minHeight: 43, backgroundColor: secondary ? surface : lime, borderRadius: 14, marginTop: 8, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink, fontSize: 12, fontWeight: '800' }}>{title}</Text></Pressable>;
}
