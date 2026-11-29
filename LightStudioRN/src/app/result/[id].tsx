import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { Animated, Image, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { useReducedMotion } from '@/studio/motion';

type ResultAction = 'project' | 'changes' | 'plan' | 'image' | 'lights';

const content: Record<ResultAction, { title: string; description: string }> = {
  project: { title: '项目保存已完成', description: '已保存所有灯位和编辑记录，之后可在“我的项目”中继续编辑。' },
  changes: { title: '更改已保存', description: '新的灯位和编辑记录已保存，之后可在“我的项目”中继续编辑。' },
  plan: { title: '灯光方案保存已完成', description: '已保存当前灯位和参数，可以在其他照片项目中复用。' },
  image: { title: '效果照片导出已完成', description: '照片已保存到系统相册。' },
  lights: { title: '灯光信息导出已完成', description: '灯位、类型、亮度和颜色参数已生成为 JSON 文件。' },
};

export default function ResultScreen() {
  const { id, action, imageUri } = useLocalSearchParams<{ id: string; action?: ResultAction; imageUri?: string }>();
  const { localStore } = useStudio();
  const insets = useSafeAreaInsets();
  const selected = action && action in content ? action : 'project';
  const result = content[selected];
  const [sourceUri, setUri] = useState<string | null>(null);
  const uri = selected === 'image' ? imageUri : sourceUri;
  const [name, setName] = useState('布光项目');
  const reduced = useReducedMotion();
  const [reveal] = React.useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reduced) { reveal.setValue(1); return; }
    Animated.spring(reveal, { toValue: 1, damping: 19, stiffness: 210, mass: 0.9, useNativeDriver: true }).start();
    return () => reveal.stopAnimation();
  }, [reduced, reveal]);

  useEffect(() => {
    let active = true;
    if (!localStore || !id) return;
    void (async () => {
      try {
        const project = await localStore.projects.get(id);
        if (!active) return;
        setName(project.name || '布光项目');
        if (project.sourceAssetId) {
          const value = await localStore.assets.resolveLocalUri(project.sourceAssetId);
          if (active) setUri(value);
        }
      } catch { /* 完成页仍可以显示操作结果。 */ }
    })();
    return () => { active = false; };
  }, [id, localStore]);

  return <View style={{ flex: 1, backgroundColor: colors.paper, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 18) }}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={{ height: 58, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center' }}>
      <Pressable accessibilityLabel="返回上一页" onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')} style={{ width: 38, height: 38, borderRadius: 19, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={21} color={colors.ink} /></Pressable>
    </View>
    <Animated.View style={{ flex: 1, paddingHorizontal: 24, alignItems: 'center', opacity: reveal, transform: [{ translateY: reveal.interpolate({ inputRange: [0, 1], outputRange: [16, 0] }) }] }}>
      <View style={{ width: 58, height: 58, borderRadius: 29, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center', marginTop: 24 }}><Ionicons name="checkmark" size={32} color={colors.ink} /></View>
      <Text style={{ color: colors.ink, fontSize: 25, fontWeight: '800', textAlign: 'center', marginTop: 18 }}>{result.title}</Text>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 20, textAlign: 'center', marginTop: 8 }}>{result.description}</Text>
      <View style={{ width: '100%', backgroundColor: colors.white, borderRadius: 22, overflow: 'hidden', marginTop: 28, borderWidth: 1, borderColor: colors.line }}>
        <View style={{ height: 230, backgroundColor: '#20231F', alignItems: 'center', justifyContent: 'center' }}>{uri ? <Image source={{ uri }} resizeMode="cover" style={{ width: '100%', height: '100%' }} /> : <Ionicons name="image-outline" size={42} color={colors.muted} />}</View>
        <View style={{ padding: 16 }}><Text numberOfLines={1} style={{ color: colors.ink, fontSize: 16, fontWeight: '800' }}>{name}</Text><Text style={{ color: colors.muted, fontSize: 11, marginTop: 5 }}>{selected === 'image' ? '已保存到系统相册' : selected === 'plan' ? '可在最近方案中查看' : selected === 'lights' ? '灯光信息文件' : '可在我的项目中继续编辑'}</Text></View>
      </View>
      <View style={{ flex: 1 }} />
      <Pressable accessibilityRole="button" onPress={() => router.dismissTo('/(tabs)')} style={{ width: '100%', minHeight: 52, borderRadius: 16, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.ink, fontSize: 15, fontWeight: '800' }}>完成</Text></Pressable>
    </Animated.View>
  </View>;
}
