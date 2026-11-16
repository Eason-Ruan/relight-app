import React, {useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Alert, Pressable, ScrollView, Text, View, useWindowDimensions} from 'react-native';
import type {LocalStore} from '../../infrastructure/storage/LocalStore';
import {photoLightsFromSnapshot, type PhotoLight} from '../../integration/PhotoLighting';
import {PhotoRelightPreview, type PhotoRelightPreviewHandle} from './PhotoRelightPreview';
import {createPhotoLight, PhotoLightControls} from './PhotoLightControls';
import {photoLightColorHex} from './photoNativeDrafts';

import type {RelightLook} from '../../../modules/spatial-relight';

const kindName = {point: '点光', area: '矩形面光', spot: '聚光'};
export function PhotoDemoEditor({store, projectId, sourceAssetId, sourceUri, revisionId, onBack}: {
  store: LocalStore; projectId: string; sourceAssetId: string; sourceUri: string; revisionId?: string; onBack(): void;
}) {
  const preview = useRef<PhotoRelightPreviewHandle>(null);
  const {height} = useWindowDimensions();
  const previewHeight = Math.min(360, Math.max(160, height * 0.4));
  const [lights, setLights] = useState<PhotoLight[]>([]), [selectedId, setSelectedId] = useState<string | null>(null);
  const [head, setHead] = useState<string | null>(null), [ready, setReady] = useState(false), [loading, setLoading] = useState(true);
  const [dirty, setDirty] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState(''), [notice, setNotice] = useState('');
  const [relightLook, setRelightLook] = useState<RelightLook>('classic');
  const [aim, setAim] = useState(false), [mode, setMode] = useState<'camera' | 'relight' | 'depth' | 'normals'>('relight');
  const [history, setHistory] = useState<Awaited<ReturnType<LocalStore['projects']['listRevisions']>>['items']>([]);
  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const project = await store.projects.get(projectId), version = revisionId ?? project.headRevisionId;
        const revision = version ? await store.projects.getRevision(version) : null;
        const versions = await store.projects.listRevisions(projectId);
        if (!active) return;
        const restored = revision ? photoLightsFromSnapshot(revision.lights) : [];
        setLights(restored); setSelectedId(restored[0]?.id ?? null); setHead(project.headRevisionId ?? null);
        setDirty(Boolean(revisionId && revisionId !== project.headRevisionId)); setHistory(versions.items);
      } catch (cause) {if (active) setError(cause instanceof Error ? cause.message : '打开照片项目失败');}
      finally {if (active) setLoading(false);}
    })();
    return () => {active = false;};
  }, [store, projectId, revisionId]);
  const enabled = lights.filter(light => light.enabled !== false).length, selected = lights.find(light => light.id === selectedId);
  function update(patch: Partial<PhotoLight>) {setLights(current => current.map(light => light.id === selectedId ? {...light, ...patch} : light)); setDirty(true); setNotice('');}
  function toggle(light: PhotoLight) {
    if (light.enabled === false && enabled >= 8) {setError('最多启用 8 盏灯，请先关闭其他灯光'); return;}
    setLights(current => current.map(item => item.id === light.id ? {...item, enabled: item.enabled === false} : item)); setDirty(true); setError('');
  }
  async function save(): Promise<boolean> {
    if (busy) return false;
    setBusy(true); setError('');
    try {
      if (!preview.current) throw new Error('请等待照片预览');
      if (enabled > 8) throw new Error('请先手动选择最多 8 盏启用的灯光');
      const snapshot = await preview.current.capture();
      const next = await store.projects.commitRevision(projectId, head, snapshot);
      const restored = photoLightsFromSnapshot(snapshot.lights);
      setHead(next); setLights(restored); setDirty(false); setNotice('已保存照片布光');
      setHistory((await store.projects.listRevisions(projectId)).items); return true;
    } catch (cause) {setError(cause instanceof Error ? cause.message : '保存失败'); return false;}
    finally {setBusy(false);}
  }
  function back() {
    if (!dirty) {onBack(); return;}
    Alert.alert('保存照片布光？', '当前有未保存的更改。', [{text: '继续编辑', style: 'cancel'}, {text: '不保存并离开', style: 'destructive', onPress: onBack}, {text: '保存并离开', onPress: () => {void save().then(ok => {if (ok) onBack();});}}]);
  }
  if (loading) return <ActivityIndicator style={{flex: 1}} />;
  return <View style={{flex: 1, backgroundColor: '#F4F5EF'}}>
    <View style={{flexDirection: 'row', justifyContent: 'space-between', padding: 12, alignItems: 'center'}}><Button text="返回" onPress={back} /><Text style={{fontWeight: '700'}}>照片补光 · {dirty ? '未保存' : '已保存'}</Text><Button text={busy ? '保存中…' : '保存'} disabled={!ready || busy || enabled > 8} onPress={() => {void save();}} /></View>
    <View style={{height: previewHeight, flexShrink: 0}}><PhotoRelightPreview technicalDemo ref={preview} workspaceId={store.workspace.workspaceId} projectId={projectId} sourceAssetId={sourceAssetId} sourceUri={sourceUri} lights={lights} activeLightId={selectedId} interactionMode={busy ? 'none' : aim ? 'aim' : 'light'} renderMode={mode} relightLook={relightLook} onReadyChange={setReady} onLightsChange={value => {setLights(value); setDirty(true);}} /></View>
    <ScrollView testID="photo-editor-controls" style={{flex: 1}} contentContainerStyle={{padding: 14, gap: 10}}>
      <View style={{flexDirection: 'row', gap: 5}}>{(['camera', 'relight', 'depth', 'normals'] as const).map(value => <Button key={value} text={{camera: '原图', relight: '补光', depth: '深度', normals: '法线'}[value]} onPress={() => setMode(value)} active={mode === value} />)}</View>
      <View testID="photo-relight-look-selector" style={{flexDirection: 'row', gap: 5}}>
        <Button text="经典" active={relightLook === 'classic'} onPress={() => setRelightLook('classic')} />
        <Button text="TypeGPU" active={relightLook === 'typegpu'} onPress={() => setRelightLook('typegpu')} />
      </View>
      <Text>同一组灯光 · 照片深度为相对预览，阴影仅来自画面内几何</Text>
      <Text style={{color: '#202A24'}}>{mode === 'camera' ? '原片 · 切换补光后调整灯位' : aim ? '点击照片上的目标调整朝向' : '点击或拖动预览可移动当前灯光'} · {enabled} / 8 启用</Text>
      {enabled > 8 ? <Text accessibilityRole="alert" style={{color: '#A24030'}}>旧方案超过 8 盏启用灯光，请关闭部分灯光后预览和保存。所有灯光均会保留。</Text> : null}
      <View style={{flexDirection: 'row', gap: 7}}>{(['point', 'area', 'spot'] as const).map(kind => <Button key={kind} text={`＋${kindName[kind]}`} disabled={enabled >= 8} onPress={() => {const light = createPhotoLight(kind, lights.length); setLights(current => [...current, light]); setSelectedId(light.id); setDirty(true);}} />)}</View>
      {lights.map((light, index) => <View key={light.id} style={{flexDirection: 'row', gap: 8, alignItems: 'center'}}><View style={{width: 17, height: 17, borderRadius: 9, backgroundColor: photoLightColorHex(light), borderWidth: 1, borderColor: '#ADB8A3'}} /><Button active={selectedId === light.id} text={`${index + 1} · ${kindName[light.kind]}`} onPress={() => setSelectedId(light.id)} /><Button text={light.enabled === false ? '启用' : '关闭'} onPress={() => toggle(light)} /><Button text="删除" onPress={() => {setLights(current => current.filter(item => item.id !== light.id)); if (selectedId === light.id) setSelectedId(lights[index + 1]?.id ?? lights[index - 1]?.id ?? null); setDirty(true);}} /></View>)}
      {selected ? <>
        {selected.kind !== 'point' ? <Button text={aim ? '点击照片选择瞄准目标' : '选点瞄准'} active={aim} onPress={() => setAim(value => !value)} /> : null}
        <PhotoLightControls light={selected} onChange={update} />
      </> : null}
      {error ? <Text accessibilityRole="alert" style={{color: '#A24030'}}>{error}</Text> : null}{notice ? <Text>{notice}</Text> : null}
      <Text style={{fontWeight: '700'}}>历史版本</Text>{history.slice(0, 10).map((revision, index) => <Button key={revision.revisionId} text={`${index === 0 ? '最近保存' : '历史版本'} · ${revision.lights.length} 盏灯 · ${new Date(revision.createdAt).toLocaleString()}`} onPress={() => {const restored = photoLightsFromSnapshot(revision.lights); setLights(restored); setSelectedId(restored[0]?.id ?? null); setDirty(true); setNotice('已载入历史，保存后创建新版本');}} />)}
    </ScrollView>
    {busy ? <View style={{position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: '#202A2444'}}><ActivityIndicator color="#202A24" /><Text style={{color: '#202A24', backgroundColor: '#F4F5EF', padding: 10, borderRadius: 10}}>正在保存照片布光…</Text></View> : null}
  </View>;
}
function Button({text, onPress, disabled = false, active = false}: {text: string; onPress(): void; disabled?: boolean; active?: boolean}) {
  return <Pressable accessibilityRole="button" accessibilityState={{disabled, selected: active}} disabled={disabled} onPress={onPress} style={{backgroundColor: active ? '#DDFB73' : '#E5EADF', padding: 10, borderRadius: 10, opacity: disabled ? 0.4 : 1}}><Text style={{color: '#202A24', fontSize: 12}}>{text}</Text></Pressable>;
}
