import { Ionicons } from '@expo/vector-icons';
import { File, Paths } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStudio } from '@/studio/store';

const ink = '#202A24';
const paper = '#F4F5EF';
const lime = '#DDFB73';
const muted = '#8B958D';
type Choice = { uri: string; name: string; width: number; height: number; mimeType?: string };

export default function SourceScreen() {
  const { templateId, source } = useLocalSearchParams<{ templateId?: string; source?: string }>();
  const store = useStudio();
  const insets = useSafeAreaInsets();
  const [choice, setChoice] = useState<Choice | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const choosing = useRef(false);

  const choose = useCallback(async () => {
    if (choosing.current) return;
    choosing.current = true;
    setMessage('');
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'], allowsEditing: false, quality: 1, shouldDownloadFromNetwork: true,
        preferredAssetRepresentationMode: ImagePicker.UIImagePickerPreferredAssetRepresentationMode.Compatible,
      });
      if (result.canceled || !result.assets.length) return;
      const asset = result.assets[0];
      let selected = new File(asset.uri);
      let mimeType = asset.mimeType;
      let width = asset.width;
      let height = asset.height;
      let ext = mimeType === 'image/png' ? '.png' : '.jpg';
      if (!selected.exists || (mimeType !== 'image/png' && mimeType !== 'image/jpeg')) {
        const rendered = await ImageManipulator.manipulate(asset.uri).renderAsync();
        const converted = await rendered.saveAsync({ format: SaveFormat.JPEG, compress: 0.95 });
        selected = new File(converted.uri);
        mimeType = 'image/jpeg'; width = converted.width; height = converted.height; ext = '.jpg';
      }
      if (!selected.exists) throw new Error('所选图片暂时无法读取，请确认照片已下载到本机后重试。');
      if (selected.size > 64 * 1024 * 1024) throw new Error('图片超过 64 MB，请选择较小的图片。');
      const copied = new File(Paths.cache, `lightstudio-selected-${Date.now()}${ext}`);
      await selected.copy(copied);
      const uri = copied.uri;
      setChoice({ uri, name: asset.fileName || '所选照片', width, height, mimeType: mimeType === 'image/png' ? 'image/png' : 'image/jpeg' });
    } catch (cause) { setMessage(cause instanceof Error ? cause.message : '无法打开相册，请重试。'); }
    finally { choosing.current = false; }
  }, []);

  async function enter() {
    if (!choice || busy) return;
    setBusy(true);
    const cylinderId = templateId && store.getTemplate(templateId)?.kind==='cylinder' ? templateId : undefined;
    const id = await store.importPhoto(choice.uri, choice.mimeType, templateId);
    setBusy(false);
    if (id) router.replace({ pathname: '/editor/[id]', params: cylinderId ? { id, templateId:cylinderId } : { id } });
  }

  const directPickerOpened = useRef(false);
  useEffect(() => {
    if (source === 'photo' && !directPickerOpened.current) {
      directPickerOpened.current = true;
      void choose();
    }
  }, [source, choose]);

  function openCamera() {
    router.push({ pathname: '/camera-permission', params: templateId ? { templateId } : {} });
  }

  return <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 16) }}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 13 }}>
      <Pressable accessibilityLabel="返回" onPress={() => choice ? setChoice(null) : router.back()} style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: '#FFFFFF', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={21} color={ink} /></Pressable>
      <Text style={{ color: ink, fontSize: 17, fontWeight: '800' }}>{choice ? '确认照片' : '新建布光项目'}</Text>
    </View>
    {!choice ? <View style={{ flex: 1, paddingHorizontal: 24, paddingTop: 56 }}>
      <Text style={{ color: muted, fontSize: 12 }}>先选择素材类型，再挑选最合适的内容</Text>
      <Text style={{ color: ink, fontSize: 30, fontWeight: '800', marginTop: 13, marginBottom: 30 }}>让光，为画面服务。</Text>
      <SourceCard title="照片布光" subtitle="一张照片，探索多种光影效果" icon="sunny-outline" button="选择照片" onPress={() => { void choose(); }} />
      <SourceCard title="实时布光" subtitle="通过相机实时预览空间中的光影" icon="camera-outline" button="打开实时相机" onPress={openCamera} />
      <View style={{ flex: 1 }} />
      <Text style={{ color: muted, fontSize: 11, lineHeight: 18, marginBottom: 12 }}>选择照片后可先确认素材，再进入布光工作台。</Text>
    </View> : <View style={{ flex: 1, paddingHorizontal: 20, paddingTop: 16 }}>
      <View style={{ flex: 1, borderRadius: 19, backgroundColor: '#20231F', overflow: 'hidden' }}>
        <Image source={{ uri: choice.uri }} resizeMode="contain" style={{ width: '100%', height: '100%' }} />
      </View>
      <Text style={{ color: ink, fontWeight: '800', fontSize: 18, marginTop: 19 }} numberOfLines={1}>{choice.name}</Text>
      <Text style={{ color: muted, fontSize: 12, marginTop: 5 }}>{choice.width} × {choice.height} · 图片</Text>
      <View style={{ flexDirection: 'row', gap: 9, marginTop: 25 }}>
        <Pressable onPress={() => { void choose(); }} style={{ flex: 1, backgroundColor: '#FFFFFF', borderRadius: 16, minHeight: 49, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: ink, fontWeight: '700' }}>重新选择</Text></Pressable>
        <Pressable onPress={() => { void enter(); }} disabled={busy} style={{ flex: 2, backgroundColor: ink, borderRadius: 16, minHeight: 49, alignItems: 'center', justifyContent: 'center' }}>{busy ? <ActivityIndicator color="#FFFFFF" /> : <Text style={{ color: '#FFFFFF', fontWeight: '800' }}>进入工作台</Text>}</Pressable>
      </View>
    </View>}
    {message ? <Text accessibilityRole="alert" style={{ color: '#A35338', fontSize: 12, marginHorizontal: 24, marginTop: 8, marginBottom: 8, lineHeight: 18 }}>{message}</Text> : null}
  </View>;
}

function SourceCard({ title, subtitle, icon, button, onPress }: { title: string; subtitle: string; icon: React.ComponentProps<typeof Ionicons>['name']; button: string; onPress(): void }) {
  return <View style={{ borderRadius: 18, backgroundColor: '#FFFFFF', padding: 17, marginBottom: 13 }}>
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}><View style={{ width: 40, height: 40, borderRadius: 20, backgroundColor: lime, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={icon} size={21} color={ink} /></View><View><Text style={{ color: ink, fontSize: 18, fontWeight: '800' }}>{title}</Text><Text style={{ color: muted, fontSize: 11, marginTop: 3 }}>{subtitle}</Text></View></View>
    <Pressable onPress={onPress} style={{ backgroundColor: ink, minHeight: 42, borderRadius: 21, marginTop: 19, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: '#FFFFFF', fontSize: 12, fontWeight: '800' }}>{button}</Text></Pressable>
  </View>;
}
