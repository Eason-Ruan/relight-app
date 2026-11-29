import { Ionicons } from '@expo/vector-icons';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useLocale } from '@/studio/i18n';

const ink = '#202A24', paper = '#F4F5EF', muted = '#7B857D', lime = '#DDFB73', white = '#FFFFFF';

/** 保存完成页：沿用导出成功页的色板与按钮规范，但用信息卡代替预览图。 */
export default function SavedScreen() {
  const { name, kind } = useLocalSearchParams<{ name?: string; kind?: string }>();
  const insets = useSafeAreaInsets();
  const { t } = useLocale();
  const live = kind === 'live';
  const liveProject = kind === 'liveProject';

  function goHome() {
    if (router.canDismiss()) router.dismissAll();
    else router.replace('/(tabs)');
  }

  return <View style={{ flex: 1, backgroundColor: paper, paddingTop: insets.top + 8 }}>
    <Stack.Screen options={{ headerShown: false, gestureEnabled: false }} />

    <View style={{ flex: 1, paddingHorizontal: 18, justifyContent: 'center' }}>
      <View style={{ backgroundColor: white, borderRadius: 20, padding: 22, alignItems: 'center' }}>
        <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: lime, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name="checkmark" size={38} color={ink} />
        </View>
        <Text style={{ color: ink, fontSize: 20, fontWeight: '800', marginTop: 14 }}>{t('保存成功')}</Text>
        <Text style={{ color: muted, fontSize: 12, lineHeight: 18, marginTop: 6, textAlign: 'center' }}>{live ? t('方案已保存，可在资产库继续使用。') : t('已保存，可在项目列表继续调整。')}</Text>

        <View style={{ alignSelf: 'stretch', backgroundColor: paper, borderRadius: 14, padding: 14, marginTop: 18, gap: 9 }}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
            <Ionicons name={live || liveProject ? 'videocam-outline' : 'image-outline'} size={15} color={muted} />
            <Text style={{ color: muted, fontSize: 11, width: 42 }}>{t('类型')}</Text>
            <Text style={{ color: ink, fontSize: 12, fontWeight: '700', flex: 1 }} numberOfLines={1}>{live ? t('实时布光方案') : liveProject ? t('实时布光') : t('照片布光')}</Text>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
            <Ionicons name="pricetag-outline" size={15} color={muted} />
            <Text style={{ color: muted, fontSize: 11, width: 42 }}>{t('名称')}</Text>
            <Text style={{ color: ink, fontSize: 12, fontWeight: '700', flex: 1 }} numberOfLines={1}>{name || t('未命名')}</Text>
          </View>
        </View>
      </View>
    </View>

    <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 18, paddingBottom: Math.max(insets.bottom, 18) }}>
      <Action title={live ? t('查看方案') : t('查看项目')} secondary onPress={() => live ? router.replace({pathname:'/(tabs)/library',params:{section:'plans'}}) : router.replace('/projects')} />
      <Action title={t('返回首页')} onPress={goHome} />
    </View>
  </View>;
}

function Action({ title, onPress, secondary = false }: { title: string; onPress(): void; secondary?: boolean }) {
  return <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => ({ flex: 1, backgroundColor: secondary ? white : lime, borderRadius: 14, minHeight: 46, paddingHorizontal: 16, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.82 : 1 })}>
    <Text style={{ color: ink, fontSize: 13, fontWeight: '800' }}>{title}</Text>
  </Pressable>;
}
