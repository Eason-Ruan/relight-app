import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import React, { useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStudio } from '@/studio/store';

const ink = '#202A24';
const paper = '#F4F5EF';
const lime = '#DDFB73';
const muted = '#8B958D';
type Choice = { uri: string; name: string; width: number; height: number; mimeType?: string; duration?: number; kind: 'photo' | 'video' };

export default function SourceScreen() {
  const { templateId } = useLocalSearchParams<{ templateId?: string }>();
  const store = useStudio();
  const insets = useSafeAreaInsets();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  async function choose(kind: 'photo' | 'video') {
    setMessage('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: kind === 'photo' ? ['images'] : ['videos'], allowsEditing: false, quality: 1, shouldDownloadFromNetwork: true });
      if (result.canceled || !result.assets.length) return;
      const asset = result.assets[0];
      let uri = asset.uri;
      if (kind === 'photo') {
        const source = new File(asset.uri);
        if (!source.exists) throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
        if (source.size > 64 * 1024 * 1024) throw new Error('图片超过 64 MB，请选择较小的图片。');
        const ext = asset.mimeType === 'image/png' ? '.png' : asset.mimeType === 'image/heic' ? '.heic' : '.jpg';
        const copied = new File(Paths.cache, `lightstudio-selected-${Date.now()}${ext}`);
        await source.copy(copied);
        uri = copied.uri;
      }
      setChoice({ uri, name: asset.fileName || (kind === 'photo' ? '所选照片' : '所选视频'), width: asset.width, height: asset.height, mimeType: asset.mimeType, duration: asset.duration ?? undefined, kind });
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : '无法打开相册，请重试。'); }
  }

  async function enter() {
    if (!choice || busy) return;
    if (choice.kind === 'video') { router.push({ pathname: '/video-workbench', params: { uri: choice.uri, name: choice.name } }); return; }
    if (templateId) { setMessage('该模板尚未提供可应用的灯光参数。请从普通图片项目开始。'); return; }
    setBusy(true);
    const id = await store.importPhoto(choice.uri, choice.mimeType);
    setBusy(false);
    if (id) router.replace({ pathname: '/editor/[id]', params: { id } });
  }

  async function openCamera() {
    if (busy) return;
    setBusy(true);
    const id = await store.createProject('camera', templateId);
    setBusy(false);
    if (id) router.replace({ pathname: '/editor/[id]', params: { id } });
  }

  return <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) }}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 13 }}>
      <Pressable accessibilityLabel="返回" onPress={() => choice ? setChoice(null) : router.back()} style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={21} color={ink} /></Pressable>
      <Text style={{ color: ink, fontSize: 17, fontWeight: '800' }}>{choice ? choice.kind === 'photo' ? '确认照片' : '确认视频' : '导入媒体项目'}</Text>
    </View>
    {!choice ? <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 56 }}>
      <Text style={{ color: muted, fontSize: 12 }}>先选择素材类型，再挑选最合适的内容</Text>
      <Text style={{ color: ink, fontSize: 30, fontWeight: '800', marginTop: 13, marginBottom: 30 }}>让光，为画面服务。</Text>
      <SourceCard title="照片" subtitle="一张照片，探索多种光影效果" icon="sunny-outline" button="选择照片" onPress={() => { void choose('photo'); }} />
      <SourceCard title="视频" subtitle="一段视频，试试整片布光思路" icon="eye-outline" button="选择视频" onPress={() => { void choose('video'); }} />
      <Pressable onPress={() => { void openCamera(); }} style={{ marginTop: 22, alignItems: 'center', padding: 13 }}><Text style={{ color: ink, fontWeight: '700', fontSize: 13 }}>或从实时相机输入  →</Text></Pressable>
      <View style={{ flex: 1 }} />
      <Text style={{ color: muted, fontSize: 11, lineHeight: 18, marginBottom: 12 }}>选择照片后可先确认素材，再进入布光工作台。</Text>
    </View> : <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 16 }}>
      <View style={{ flex: 1, borderRadius: 19, backgroundColor: '#20231F', overflow: 'hidden' }}>
        {choice.kind === 'video' ? <VideoPreview uri={choice.uri} /> : <Image source={{ uri: choice.uri }} resizeMode="contain" style={{ width: '100%', height: '100%' }} />}
      </View>
      <Text style={{ color: ink, fontWeight: '800', fontSize: 18, marginTop: 19 }} numberOfLines={1}>{choice.name}</Text>
      <Text style={{ color: muted, fontSize: 12, marginTop: 5 }}>{choice.width} × {choice.height}{choice.kind === 'video' && choice.duration ? ` · ${Math.ceil(choice.duration / 1000)} 秒` : ''} · {choice.kind === 'photo' ? '图片' : '视频'}</Text>
      <View style={{ flexDirection: 'row', gap: 9, marginTop: 25 }}>
        <Pressable onPress={() => { void choose(choice.kind); }} style={{ flex: 1, backgroundColor: '#FFFFFF', borderRadius: 16, minHeight: 49, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink, fontWeight: '700' }}>重新选择</Text></Pressable>
        <Pressable onPress={() => { void enter(); }} disabled={busy} style={{ flex: 2, backgroundColor: ink, borderRadius: 16, minHeight: 49, alignItems: 'center', justifyContent: 'center' }}>{busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: '#FFFFFF', fontWeight: '800' }}>进入工作台</Text>}</Pressable>
      </View>
    </View>}
    {message ? <Text accessibilityRole="alert" style={{ color: '#A35338', fontSize: 12, marginHorizontal: 24, marginTop: 8, marginBottom: 8, lineHeight: 18 }}>{message}</Text> : null}
  </View>;
}

function VideoPreview({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return <VideoView player={player} nativeControls contentFit="contain" style={{ width: '100%', height: '100%' }} />;
}

function SourceCard({ title, subtitle, icon, button, onPress }: { title: string; subtitle: string; icon: React.ComponentProps<typeof Ionicons>['name']; button: string; onPress(): void }) {
  return <View style={{ borderRadius: 18, backgroundColor: '#FFFFFF', padding: 17, marginBottom: 13 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}><View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: lime, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icon} size={21} color={ink} /></View><View><Text style={{ color: ink, fontSize: 18, fontWeight: '800' }}>{title}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{subtitle}</Text></View></View>
    <Pressable onPress={onPress} style={{ backgroundColor: ink, minHeight: 42, borderRadius: 21, marginTop: 19, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{button}</Text></Pressable>
  </View>;
}
