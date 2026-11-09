import { Ionicons } from '@expo/vector-icons';
import Slider from '@react-native-community/slider';
import { useEvent, useEventListener } from 'expo';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useVideoPlayer, VideoView } from 'expo-video';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

const ink = '#202A24';
const paper = '#F4F5EF';
const muted = '#8B958D';
const lime = '#DDFB73';
const seconds = (value: number) => `${Math.floor(value / 60).toString().padStart(2, '0')}:${Math.floor(value % 60).toString().padStart(2, '0')}`;

export default function VideoWorkbenchScreen() {
  const { uri, name } = useLocalSearchParams<{ uri: string; name?: string }>();
  const insets = useSafeAreaInsets();
  const player = useVideoPlayer(uri || null, (video) => { video.timeUpdateEventInterval = 0.1; video.pause(); });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const [currentTime, setCurrentTime] = useState(0);
  const [loadedDuration, setLoadedDuration] = useState(0);
  useEventListener(player, 'timeUpdate', ({ currentTime: time }) => setCurrentTime(time));
  useEventListener(player, 'sourceLoad', ({ duration: time }) => setLoadedDuration(time));
  const [mode, setMode] = useState<'original' | 'effect' | 'reference'>('effect');
  const [panel, setPanel] = useState<'add' | 'complete' | null>(null);
  const [lightCount, setLightCount] = useState(0);
  const [notice, setNotice] = useState('');
  const duration = loadedDuration || (Number.isFinite(player.duration) ? player.duration : 0);

  return <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 12) }}>
    <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />
    <View style={{ height: 58, paddingHorizontal: 16, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <Pressable onPress={() => router.back()} style={{ width: 35, height: 35, borderRadius: 18, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={20} color={ink} /></Pressable>
      <View style={{ flex: 1 }}><Text style={{ color: ink, fontSize: 17, fontWeight: '800' }}>视频布光</Text><Text style={{ color: muted, fontSize: 10, marginTop: 2 }} numberOfLines={1}>{name || '所选视频'} · 本次预览</Text></View>
      <Pressable onPress={() => setNotice('视频项目保存需要媒体处理能力，当前可预览原片与设计界面。')} style={{ backgroundColor: '#FFFFFF', borderRadius: 17, paddingHorizontal: 12, paddingVertical: 9 }}><Text style={{ color: ink, fontSize: 10, fontWeight: '700' }}>存草稿</Text></Pressable>
      <Pressable onPress={() => setPanel('complete')} style={{ backgroundColor: ink, borderRadius: 17, paddingHorizontal: 12, paddingVertical: 9 }}><Text style={{ color: '#FFFFFF', fontSize: 10, fontWeight: '700' }}>下一步</Text></Pressable>
    </View>
    <View style={{ marginHorizontal: 16, marginBottom: 10, height: 35, backgroundColor: '#E8EAE5', borderRadius: 19, padding: 3, flexDirection: 'row' }}>{([['original', '原片'], ['effect', '模拟光效'], ['reference', '灯位参考']] as const).map(([value, label]) => <Pressable key={value} onPress={() => setMode(value)} style={{ flex: 1, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: mode === value ? '#FFFFFF' : 'transparent' }}><Text style={{ color: mode === value ? ink : muted, fontSize: 11, fontWeight: mode === value ? '800' : '500' }}>{label}</Text></Pressable>)}</View>
    <View style={{ flex: 1, minHeight: 250, marginHorizontal: 16, backgroundColor: '#20231F', borderRadius: 19, overflow: 'hidden' }}>
      {uri ? <VideoView player={player} nativeControls={false} contentFit="contain" style={{ width: '100%', height: '100%' }} /> : null}
      <View pointerEvents="none" style={{ position: 'absolute', top: 12, left: 12, backgroundColor: '#263128CC', borderRadius: 11, paddingHorizontal: 10, paddingVertical: 6 }}><Text style={{ color: '#FFFFFF', fontSize: 10 }}>{mode === 'original' ? '原片' : mode === 'effect' ? '模拟光效待接入 · 原片预览' : '灯位参考待接入'}</Text></View>
    </View>
    <View style={{ paddingHorizontal: 16, paddingTop: 12 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}><Pressable onPress={() => isPlaying ? player.pause() : player.play()} accessibilityLabel={isPlaying ? '暂停' : '播放'} style={{ width: 31, height: 31, borderRadius: 16, backgroundColor: ink, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={isPlaying ? 'pause' : 'play'} size={16} color="#FFFFFF" /></Pressable><Text style={{ color: muted, fontSize: 10 }}>{seconds(currentTime)} / {seconds(duration)}</Text><Text style={{ color: muted, fontSize: 10, marginLeft: 'auto' }}>全片应用布光</Text></View>
      <Slider minimumValue={0} maximumValue={Math.max(duration, 1)} value={currentTime} onSlidingComplete={(time) => { player.seekBy(time - player.currentTime); }} minimumTrackTintColor={lime} maximumTrackTintColor="#D8DED4" thumbTintColor={ink} />
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginBottom: 10 }}><Text style={{ color: ink, fontSize: 14, fontWeight: '800' }}>当前布光</Text><Text style={{ color: muted, fontSize: 11 }}>{lightCount} 盏灯</Text></View>
      <View style={{ backgroundColor: '#FFFFFF', borderRadius: 17, height: 62, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-around' }}><Pressable onPress={() => router.back()} style={{ alignItems: 'center', width: 72 }}><Ionicons name="folder-outline" size={19} color={ink} /><Text style={{ color: muted, fontSize: 9, marginTop: 3 }}>更换素材</Text></Pressable><Pressable onPress={() => setPanel('add')} style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: lime, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="add" size={23} color={ink} /></Pressable><Pressable onPress={() => setMode(mode === 'original' ? 'effect' : 'original')} style={{ alignItems: 'center', width: 72 }}><Ionicons name="eye-outline" size={19} color={ink} /><Text style={{ color: muted, fontSize: 9, marginTop: 3 }}>查看原片</Text></Pressable></View>
      {notice ? <Text style={{ color: '#A35338', fontSize: 11, marginTop: 8, textAlign: 'center' }}>{notice}</Text> : null}
    </View>
    {panel ? <View style={{ position: 'absolute', inset: 0, backgroundColor: '#202A2455', justifyContent: 'flex-end' }}><Pressable onPress={() => setPanel(null)} style={{ flex: 1 }} /><View style={{ backgroundColor: paper, borderTopLeftRadius: 22, borderTopRightRadius: 22, padding: 19, paddingBottom: Math.max(insets.bottom, 18) }}><Text style={{ color: ink, fontSize: 19, fontWeight: '800', marginBottom: 7 }}>{panel === 'add' ? '添加灯光' : '完成当前布光'}</Text><Text style={{ color: muted, fontSize: 12, marginBottom: 14 }}>{panel === 'add' ? '视频灯位目前仅用于本次界面预览，不会保存到项目。' : '视频预览已准备好；成片导出需要接入后端媒体处理。'}</Text>{panel === 'add' ? <View style={{ flexDirection: 'row', gap: 7 }}>{(['点光源', '面光源', '聚光灯'] as const).map((label) => <Pressable key={label} onPress={() => { setLightCount((count) => count + 1); setPanel(null); setNotice(`${label}已添加到本次预览，尚未保存。`); }} style={{ flex: 1, backgroundColor: '#FFFFFF', borderRadius: 15, padding: 15, alignItems: 'center' }}><Ionicons name="sunny-outline" size={20} color={ink} /><Text style={{ color: ink, fontSize: 11, fontWeight: '700', marginTop: 8 }}>{label}</Text></Pressable>)}</View> : <><Pressable onPress={() => { setPanel(null); setNotice('视频项目保存需要后端媒体处理能力。'); }} style={{ backgroundColor: '#FFFFFF', borderRadius: 13, padding: 13, alignItems: 'center', marginBottom: 8 }}><Text style={{ color: ink, fontWeight: '700' }}>保存项目</Text></Pressable><Pressable onPress={() => { setPanel(null); router.push({ pathname: '/export/[id]', params: { id: 'preview', type: 'video' } }); }} style={{ backgroundColor: lime, borderRadius: 13, padding: 13, alignItems: 'center' }}><Text style={{ color: ink, fontWeight: '800' }}>导出效果视频</Text></Pressable></>}</View></View> : null}
  </View>;
}
