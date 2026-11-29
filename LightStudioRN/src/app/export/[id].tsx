import {Ionicons} from '@expo/vector-icons';
import {File, Paths} from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import {Stack, router, useLocalSearchParams} from 'expo-router';
import React, {useCallback, useEffect, useRef, useState} from 'react';
import {ActivityIndicator, Image, Pressable, Text, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';
import {exportPhoto, shareExport, loadSavedExportPlan, photoExportRequest, lightingExportJSON, type SavedExportPlan, type PhotoExportResult} from '@relight/mobile';
import {useStudio} from '@/studio/store';

const ink = '#202A24', paper = '#F4F5EF', muted = '#7B857D', lime = '#DDFB73';
type State = 'settings' | 'working' | 'success' | 'failure';
const message = (cause: unknown) => cause instanceof Error ? cause.message : '导出失败，请重试';

export default function ExportScreen() {
  const {id, revisionId, type} = useLocalSearchParams<{id: string; revisionId?: string; type?: string}>();
  const {localStore} = useStudio();
  const insets = useSafeAreaInsets();
  const kind = type === 'lights' ? 'lights' : 'image';
  const [format, setFormat] = useState<'JPG' | 'PNG'>('JPG');
  const [quality, setQuality] = useState<'original' | 'small'>('original');
  const [state, setState] = useState<State>('settings');
  const [error, setError] = useState('');
  const [plan, setPlan] = useState<SavedExportPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [file, setFile] = useState<File | null>(null);
  const [result, setResult] = useState<PhotoExportResult | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [previewLoading, setPreviewLoading] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [previewAttempt, setPreviewAttempt] = useState(0);
  const mounted = useRef(true);
  const working = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active) return null;
      setPlan(null); setLoading(true); setError('');
      if (!localStore || !id || id === 'preview') throw new Error('项目尚未准备好，请返回项目后重试');
      return loadSavedExportPlan(localStore, id, revisionId, kind === 'image');
    }).then(saved => {
      if (active && saved) { setPlan(saved); setLoading(false); }
    }).catch(cause => { if (active) { setLoading(false); setError(message(cause)); } });
    return () => { active = false; };
  }, [id, revisionId, localStore, loadAttempt, kind]);

  useEffect(() => {
    if (!plan || kind !== 'image') return;
    let active = true;
    let temporary: File | undefined;
    void Promise.resolve().then(() => {
      if (!active) return null;
      setPreview(null); setPreviewError(''); setPreviewLoading(true);
      return exportPhoto(photoExportRequest(plan, 'JPG', 'small'));
    }).then(rendered => {
      if (!rendered) return;
      temporary = new File(rendered.uri);
      if (active) { setPreview(rendered.uri); setPreviewLoading(false); }
      else temporary.delete();
    }).catch(cause => { if (active) { setPreviewError(message(cause)); setPreviewLoading(false); } });
    return () => { active = false; if (temporary) temporary.delete(); };
  }, [plan, kind, previewAttempt]);

  const startExport = useCallback(async () => {
    if (working.current) return;
    if (!plan) { setLoadAttempt(value => value + 1); setState('settings'); return; }
    working.current = true; setState('working'); setError('');
    try {
      if (kind === 'lights') {
        const output = new File(Paths.document, `LightStudio-${plan.revision.revisionId}-${Date.now()}.json`);
        output.create(); await output.write(lightingExportJSON(plan));
        if (mounted.current) { setFile(output); setResult(null); setState('success'); router.push({pathname:'/result/[id]', params:{id, action:'lights'}}); }
      } else {
        const rendered = await exportPhoto(photoExportRequest(plan, format, quality));
        const permission = await MediaLibrary.requestPermissionsAsync(true, ['photo']);
        if (permission.status !== 'granted') throw new Error('请允许打光助手添加照片，再重试导出到系统相册。');
        await MediaLibrary.Asset.create(rendered.uri);
        if (mounted.current) { setFile(new File(rendered.uri)); setResult(rendered); setState('success'); router.push({pathname:'/result/[id]', params:{id, action:'image', imageUri:rendered.uri}}); }
      }
    } catch (cause) { if (mounted.current) { setError(message(cause)); setState('failure'); } }
    finally { working.current = false; }
  }, [id, plan, kind, format, quality]);

  async function shareFile() {
    if (!file) return;
    try {
      const shared = await shareExport(file.uri);
      if (shared.error) setError(shared.error);
    } catch (cause) { setError(message(cause)); }
  }
  async function previewFile() {
    if (!file) return;
    try { await file.preview({title: file.name}); }
    catch (cause) { setError(message(cause)); }
  }
  const cleanPreview = result?.uri || preview;
  return <View style={{flex: 1, backgroundColor: paper, paddingTop: insets.top}}>
    <Stack.Screen options={{headerShown: false}} />
    <View style={{paddingHorizontal: 17, height: 60, flexDirection: 'row', alignItems: 'center', gap: 10}}>
      <Pressable accessibilityLabel="返回编辑" onPress={() => router.back()} style={{width: 35, height: 35, borderRadius: 18, backgroundColor: '#FFF', alignItems: 'center', justifyContent: 'center'}}><Ionicons name="chevron-back" size={20} color={ink} /></Pressable>
      <View style={{flex: 1}}><Text style={{color: ink, fontSize: 17, fontWeight: '800'}}>{kind === 'lights' ? '灯光信息' : '效果图片'}</Text><Text style={{color: muted, fontSize: 10, marginTop: 2}}>{plan?.projectName || '读取项目中'}{plan ? ` · ${plan.revision.lights.length} 盏灯` : ''}</Text></View>
      {plan ? <Text style={{color: muted, fontSize: 10}}>已保存版本</Text> : null}
    </View>
    <View style={{marginHorizontal: 16, borderRadius: 18, flex: 1, backgroundColor: '#262824', overflow: 'hidden', alignItems: 'center', justifyContent: 'center'}}>
      {cleanPreview ? <Image accessibilityLabel="无标记补光成片预览" source={{uri: cleanPreview}} style={{width: '100%', height: '100%'}} resizeMode="contain" /> : kind === 'image' ? <View style={{alignItems: 'center', padding: 22}}>
        {previewLoading || loading ? <><ActivityIndicator color={lime} /><Text style={{color: '#FFF', fontSize: 12, marginTop: 12}}>正在生成成片预览…</Text></> : <><Text style={{color: '#FFF', textAlign: 'center', fontSize: 12}}>{previewError || error || '成片预览尚未就绪'}</Text>{plan ? <Action title="重试预览" onPress={() => setPreviewAttempt(value => value + 1)} /> : null}</>}
      </View> : <Ionicons name="document-text-outline" size={64} color={lime} />}
    </View>
    <View style={{padding: 20, paddingBottom: Math.max(insets.bottom, 18)}}>
      <Text style={{color: ink, fontSize: 20, fontWeight: '800'}}>{kind === 'lights' ? '导出灯光信息' : '导出效果图片'}</Text>
      <Text style={{color: muted, fontSize: 11, marginTop: 5, marginBottom: 15}}>{kind === 'lights' ? 'JSON 包含已保存版本、环境曝光与全部灯光参数' : '成片保留补光与阴影，不包含灯泡和编辑标记'}</Text>
      {error && state === 'settings' ? <Text accessibilityRole="alert" style={{color: '#A34534', fontSize: 12, marginBottom: 8}}>{error}</Text> : null}
      {kind === 'image' ? <>
        <View style={{flexDirection: 'row', gap: 7, marginBottom: 12}}>{(['JPG', 'PNG'] as const).map(option => <Pressable accessibilityRole="radio" accessibilityState={{checked: format === option}} key={option} onPress={() => setFormat(option)} style={{flex: 1, backgroundColor: format === option ? ink : '#FFF', borderRadius: 19, padding: 10, alignItems: 'center'}}><Text style={{color: format === option ? '#FFF' : ink, fontSize: 11, fontWeight: '700'}}>{option}</Text></Pressable>)}</View>
        <Pressable accessibilityLabel="切换导出分辨率" onPress={() => setQuality(quality === 'original' ? 'small' : 'original')} style={{backgroundColor: '#FFF', borderRadius: 12, padding: 12, flexDirection: 'row', justifyContent: 'space-between', marginBottom: 8}}><Text style={{color: muted, fontSize: 11}}>分辨率</Text><Text style={{color: ink, fontSize: 11}}>{quality === 'original' ? '原图完整尺寸' : '较小文件 · 长边最多 2048'}</Text></Pressable>
      </> : null}
      <View style={{flexDirection: 'row', gap: 8}}><Action title="取消" secondary onPress={() => router.back()} /><Action title={loading ? '读取中…' : !plan ? '重新读取' : '开始导出'} disabled={loading} onPress={() => { void startExport(); }} /></View>
    </View>
    {state !== 'settings' ? <View style={{position: 'absolute', inset: 0, backgroundColor: '#202A2466', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28}}><View style={{width: '100%', backgroundColor: paper, borderRadius: 20, padding: 20}}>
      {state === 'working' ? <><Text style={{color: ink, fontSize: 20, fontWeight: '800'}}>正在导出</Text><Text style={{color: muted, fontSize: 12, marginVertical: 16}}>正在生成已保存版本的成片…</Text><ActivityIndicator color={ink} /></> : null}
      {state === 'success' ? <><Text style={{color: ink, fontSize: 20, fontWeight: '800'}}>导出完成</Text>{result ? <Image source={{uri: result.uri}} style={{width: '100%', height: 160, marginTop: 12}} resizeMode="contain" /> : null}<Text style={{color: muted, fontSize: 12, lineHeight: 18, marginVertical: 10}}>{result ? `${result.width} × ${result.height} · ${result.format}` : file?.name}{'\n'}{result ? '效果图片已保存到系统相册，也可以继续分享。' : '使用系统分享菜单保存到文件或分享。'}</Text>{error ? <Text accessibilityRole="alert" style={{color: '#A34534', fontSize: 12}}>{error}</Text> : null}<Action title="分享文件" onPress={() => { void shareFile(); }} /><Action title="查看文件" secondary onPress={() => { void previewFile(); }} /><Action title="继续编辑" secondary onPress={() => router.back()} /></> : null}
      {state === 'failure' ? <><Text style={{color: ink, fontSize: 20, fontWeight: '800'}}>暂时未能导出</Text><Text accessibilityRole="alert" style={{color: muted, fontSize: 12, lineHeight: 19, marginVertical: 12}}>{error}</Text><Action title="重试导出" onPress={() => { void startExport(); }} /><Action title="修改导出设置" secondary onPress={() => setState('settings')} /><Action title="返回编辑" secondary onPress={() => router.back()} /></> : null}
    </View></View> : null}
  </View>;
}
function Action({title, onPress, secondary = false, disabled = false}: {title: string; onPress(): void; secondary?: boolean; disabled?: boolean}) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={{backgroundColor: secondary ? '#FFF' : lime, opacity: disabled ? 0.5 : 1, borderRadius: 14, minHeight: 42, minWidth: 100, marginTop: 7, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center'}}><Text style={{color: ink, fontSize: 12, fontWeight: '800'}}>{title}</Text></Pressable>;
}
