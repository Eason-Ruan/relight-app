import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStudio } from '@/studio/store';

const ink = '#202A24';
const paper = '#F4F5EF';
const muted = '#8B958D';
const lime = '#DDFB73';
type ExportType = 'image' | 'video' | 'lights';
type State = 'settings' | 'working' | 'success' | 'failure';

export default function ExportScreen() {
  const { id, type } = useLocalSearchParams<{ id: string; type?: ExportType }>();
  const { localStore } = useStudio();
  const insets = useSafeAreaInsets();
  const [kind] = useState<ExportType>(type === 'lights' ? 'lights' : type === 'video' ? 'video' : 'image');
  const [format, setFormat] = useState<'JPG' | 'PNG' | 'MP4' | 'MOV'>('JPG');
  const [quality, setQuality] = useState<'original' | 'small'>('original');
  const [audio, setAudio] = useState(true);
  const [state, setState] = useState<State>('settings');
  const [error, setError] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [photoUri, setPhotoUri] = useState<string | null>(null);
  const [projectName, setProjectName] = useState('布光项目');
  const [lightCount, setLightCount] = useState(0);

  useEffect(() => {
    let active = true;
    void (async () => {
      if (!localStore || !id || id === 'preview') return;
      try {
        const project = await localStore.projects.get(id);
        if (!active) return;
        setProjectName(project.name || '布光项目');
        if (project.sourceAssetId) setPhotoUri(await localStore.assets.resolveLocalUri(project.sourceAssetId));
        if (project.headRevisionId) {
          const revision = await localStore.projects.getRevision(project.headRevisionId);
          if (active) setLightCount(revision.lights.length);
        }
      } catch (cause) { if (active) setError(cause instanceof Error ? cause.message : '项目读取失败'); }
    })();
    return () => { active = false; };
  }, [id, localStore]);

  async function startExport() {
    if (kind === 'video') { setError('当前媒体引擎尚未提供视频渲染与导出接口。'); setState('failure'); return; }
    if (!localStore || !id) { setError('项目尚未准备好'); setState('failure'); return; }
    setState('working'); setError('');
    if (kind !== 'lights') {
      setError('当前渲染引擎尚未提供图片成片导出接口。灯位方案已保存在项目中。');
      setState('failure'); return;
    }
    try {
      const project = await localStore.projects.get(id);
      if (!project.headRevisionId) throw new Error('请先在工作台保存灯光方案');
      const revision = await localStore.projects.getRevision(project.headRevisionId);
      const output = new File(Paths.document, `LightStudio-${Date.now()}.json`);
      output.create();
      await output.write(JSON.stringify({ format: 'LightStudio lighting information', version: 1, project: { id, name: project.name }, exportedAt: new Date().toISOString(), lights: revision.lights }, null, 2));
      setFile(output); setState('success');
    } catch (cause) { setError(cause instanceof Error ? cause.message : '导出失败，请重试'); setState('failure'); }
  }

  async function previewFile() {
    if (!file) return;
    try { await file.preview({ title: file.name }); }
    catch (cause) { setError(cause instanceof Error ? cause.message : '无法打开文件'); setState('failure'); }
  }

  return <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top }}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={{ paddingHorizontal: 17, height: 60, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Pressable onPress={() => router.back()} style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={20} color={ink} /></Pressable>
      <View style={{ flex: 1 }}><Text style={{ color: ink, fontSize: 17, fontWeight: '800' }}>{kind === 'video' ? '视频布光' : '图片布光'}</Text><Text style={{ color: muted, fontSize: 10, marginTop: 2 }}>{projectName} · {lightCount} 盏灯</Text></View>
      <View style={{ backgroundColor: '#FFFFFF', paddingHorizontal: 12, paddingVertical: 9, borderRadius: 17 }}><Text style={{ color: ink, fontSize: 10, fontWeight: '700' }}>已存草稿</Text></View>
    </View>
    <View style={{ marginHorizontal: 16, borderRadius: 18, flex: 1, backgroundColor: '#262824', overflow: 'hidden' }}>{photoUri ? <Image source={{ uri: photoUri }} style={{ width: '100%', height: '100%' }} resizeMode="cover" /> : null}<View style={{ position: 'absolute', top: 12, left: 12, backgroundColor: '#263128CC', borderRadius: 10, paddingHorizontal: 9, paddingVertical: 5 }}><Text style={{ color: '#FFFFFF', fontSize: 10 }}>原图参考</Text></View></View>
    <View style={{ backgroundColor: paper, borderTopLeftRadius: 22, borderTopRightRadius: 22, marginTop: -10, padding: 20, paddingBottom: Math.max(insets.bottom, 18) }}>
      <View style={{ width: 34, height: 4, borderRadius: 2, backgroundColor: '#CDD3CA', alignSelf: 'center', marginBottom: 15 }} />
      <Text style={{ color: ink, fontSize: 20, fontWeight: '800' }}>{kind === 'lights' ? '导出灯光信息' : kind === 'video' ? '导出效果视频' : '导出效果图片'}</Text>
      <Text style={{ color: muted, fontSize: 11, marginTop: 4, marginBottom: 15 }}>{kind === 'lights' ? '保存当前灯位和参数，供后续查看与联调' : '选择导出格式与画质'}</Text>
      {kind === 'lights' ? <><View style={{ gap: 8, marginBottom: 15 }}>{['灯位信息', '灯光类型与亮度参数', '灯光颜色与位置'].map((label) => <View key={label} style={{ backgroundColor: '#FFFFFF', borderRadius: 11, padding: 10, flexDirection: 'row', alignItems: 'center', gap: 9 }}><Ionicons name="checkmark-circle" color={lime} size={18} /><Text style={{ color: ink, fontSize: 12 }}>{label}</Text></View>)}</View><Text style={{ color: muted, fontSize: 11, marginBottom: 8 }}>文件格式 · JSON</Text></> : <>
        <View style={{ flexDirection: 'row', gap: 7, marginBottom: 12 }}>{(kind === 'image' ? ['JPG', 'PNG'] as const : ['MP4', 'MOV'] as const).map((option) => <Pressable key={option} onPress={() => setFormat(option)} style={{ flex: 1, backgroundColor: format === option ? ink : '#FFFFFF', borderRadius: 19, padding: 10, alignItems: 'center' }}><Text style={{ color: format === option ? '#FFFFFF' : ink, fontSize: 11, fontWeight: '700' }}>{option}</Text></Pressable>)}</View>
        <Pressable onPress={() => setQuality(quality === 'original' ? 'small' : 'original')} style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}><Text style={{ color: muted, fontSize: 11 }}>分辨率</Text><Text style={{ color: ink, fontSize: 11 }}>{quality === 'original' ? '与原素材一致' : '较小文件'}</Text></Pressable>
        {kind === 'video' ? <Pressable onPress={() => setAudio(!audio)} style={{ backgroundColor: '#FFFFFF', borderRadius: 12, padding: 12, flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8 }}><Text style={{ color: muted, fontSize: 11 }}>保留原音频</Text><Ionicons name={audio ? 'toggle' : 'toggle-outline'} color={audio ? ink : muted} size={22} /></Pressable> : null}
      </>}
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}><Action title="取消" secondary onPress={() => router.back()} /><Action title="开始导出" onPress={() => { void startExport(); }} /></View>
    </View>
    {state !== 'settings' ? <View style={{ position: 'absolute', inset: 0, backgroundColor: '#202A2455', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 34 }}><View style={{ width: '100%', backgroundColor: paper, borderRadius: 20, padding: 20 }}>
      {state === 'working' ? <><Text style={{ color: ink, fontSize: 20, fontWeight: '800' }}>正在导出</Text><Text style={{ color: muted, fontSize: 12, marginVertical: 16 }}>正在生成文件…</Text><ActivityIndicator color={ink} /></> : null}
      {state === 'success' ? <><View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: lime, alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}><Ionicons name="checkmark" color={ink} size={22} /></View><Text style={{ color: ink, fontSize: 20, fontWeight: '800' }}>导出完成</Text><Text style={{ color: muted, fontSize: 12, lineHeight: 18, marginTop: 6, marginBottom: 12 }}>{file?.name}{'\n'}文件已保存到应用文档中。</Text><Action title="查看导出文件" onPress={() => { void previewFile(); }} /><Action title="继续编辑" secondary onPress={() => router.back()} /></> : null}
      {state === 'failure' ? <><Text style={{ color: ink, fontSize: 20, fontWeight: '800' }}>暂时未能导出</Text><Text accessibilityRole="alert" style={{ color: muted, fontSize: 12, lineHeight: 19, marginTop: 10, marginBottom: 13 }}>{error}</Text><Action title="重试导出" onPress={() => { void startExport(); }} /><Action title="返回编辑" secondary onPress={() => router.back()} /></> : null}
    </View></View> : null}
  </View>;
}

function Action({ title, onPress, secondary = false }: { title: string; onPress(): void; secondary?: boolean }) {
  return <Pressable onPress={onPress} style={{ flex: 1, backgroundColor: secondary ? '#FFFFFF' : lime, borderRadius: 14, minHeight: 42, marginTop: 7, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink, fontSize: 12, fontWeight: '800' }}>{title}</Text></Pressable>;
}
