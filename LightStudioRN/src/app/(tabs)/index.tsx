import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React from 'react';
import { useLocale } from '@/studio/i18n';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import { MediaSource, templates } from '@/studio/data';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, Page, PageTitle, SceneArtwork, SectionHeader, TemplateCard } from '@/studio/ui';

const shortcuts: { source: MediaSource; title: string; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
  { source: 'camera', title: '实时相机', icon: 'camera-outline' },
  { source: 'photo', title: '导入图片', icon: 'image-outline' },
];

export default function HomeScreen() {
  const { t } = useLocale();
  const store = useStudio();
  const [launching, setLaunching] = React.useState<MediaSource | null>(null);
  const openShortcut = async (source: MediaSource) => {
    if (launching) return;
    if (source === 'camera') {
      router.push('/camera-permission');
      return;
    }
    setLaunching(source);
    const id = await store.choosePhoto();
    setLaunching(null);
    if (id) router.push({ pathname: '/editor/[id]', params: { id } });
  };
  return <Page tab>
    {store.dataError ? <Text style={{color:colors.danger}}>{store.dataError}</Text> : null}
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <PageTitle title={t("\u6253\u5149\u52a9\u624b")} subtitle={t("\u8ba9\u6bcf\u4e00\u675f\u5149\u90fd\u6709\u65b9\u5411")} />
      <Pressable onPress={() => router.push('/(tabs)/profile')} accessibilityRole="button" accessibilityLabel={t("\u4e2a\u4eba\u4e0e\u8bbe\u7f6e")} style={{ marginBottom: 20 }}><Ionicons name="person-circle-outline" size={27} color={colors.ink} /></Pressable>
    </View>
    <LinearGradient colors={[colors.ink, '#405B4A']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: 22, padding: 21, marginBottom: 18, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: 160, height: 160, borderRadius: 80, backgroundColor: 'rgba(221,251,115,0.13)', right: -30, top: -48 }} />
      <Text style={{ color: colors.gold, fontSize: 10, fontWeight: '800', letterSpacing: 1.7 }}>START A NEW SETUP</Text>
      <Text style={{ color: colors.white, fontSize: 25, fontWeight: '800', marginTop: 13 }}>{t("\u628a\u5149\uff0c\u5148\u8bbe\u8ba1\u597d\u3002")}</Text>
      <Text style={{ color: '#D6E0D7', fontSize: 12, marginTop: 8 }}>{t("\u9009\u62e9\u7d20\u6750\uff0c\u8bd5\u4e00\u5957\u9002\u5408\u4f60\u7684\u5e03\u5149\u3002")}</Text>
      <Pressable onPress={() => router.push('/source')} style={{ flexDirection: 'row', gap: 8, alignItems: 'center', alignSelf: 'flex-start', backgroundColor: colors.gold, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, marginTop: 20 }} accessibilityRole="button">
        <Text style={{ color: colors.ink, fontSize: 12, fontWeight: '800' }}>{t("\u5f00\u59cb\u5e03\u5149")}</Text><Ionicons name="arrow-forward" size={15} color={colors.ink} />
      </Pressable>
    </LinearGradient>
    <View style={{ flexDirection: 'row', gap: 9, marginBottom: 26 }}>
      {shortcuts.map((item) => <Pressable key={item.source} disabled={launching !== null} onPress={() => { void openShortcut(item.source); }} style={({ pressed }) => ({ flex: 1, backgroundColor: colors.white, borderRadius: 15, padding: 13, height: 89, justifyContent: 'space-between', opacity: launching && launching !== item.source ? 0.48 : pressed ? 0.75 : 1 })} accessibilityRole="button" accessibilityLabel={t(item.title)}>
        {launching === item.source ? <ActivityIndicator color={colors.ink} style={{ alignSelf: 'flex-start' }} /> : <Ionicons name={item.icon} size={22} color={colors.ink} />}<Text style={{ color: colors.ink, fontWeight: '700', fontSize: 11 }}>{t(item.title)}</Text>
      </Pressable>)}
    </View>
    <Pressable onPress={() => router.push('/projects')} accessibilityRole="button" style={({ pressed }) => [{ backgroundColor: colors.white, borderRadius: 18, borderWidth: 1, borderColor: colors.line, padding: 16, marginBottom: 25, flexDirection: 'row', alignItems: 'center', gap: 13 }, pressed && { opacity: 0.78 }]}>
      <View style={{ width: 44, height: 44, borderRadius: 14, backgroundColor: '#E9EDE5', alignItems: 'center', justifyContent: 'center' }}><Ionicons name="folder-open-outline" size={23} color={colors.ink} /></View>
      <View style={{ flex: 1 }}><Text style={{ color: colors.ink, fontSize: 16, fontWeight: '800' }}>{t('我的项目')}</Text><Text style={{ color: colors.muted, fontSize: 11, marginTop: 4 }}>{store.projects.length ? t('已保存 {n} 个项目，点击继续编辑', { n: store.projects.length }) : t('查看和管理你的布光项目')}</Text></View>
      <Ionicons name="chevron-forward" size={17} color={colors.muted} />
    </Pressable>
    <SectionHeader title={t("最近方案")} action={t("查看全部")} onAction={() => router.push({ pathname: '/(tabs)/library', params: { section: 'plans' } })} />
    <View style={{ gap: 9, marginBottom: 26 }}>{store.personalTemplates.length ? store.personalTemplates.slice(0, 3).map((plan) => <Pressable key={plan.id} onPress={() => router.push({ pathname: '/template/[id]', params: { id: plan.id } })} accessibilityRole="button" accessibilityLabel={plan.name} style={({ pressed }) => [{ backgroundColor: colors.white, borderRadius: 17, padding: 9, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.line }, pressed && { opacity: 0.78 }]}>
      <View style={{ width: 65 }}><SceneArtwork styleId={plan.style} height={65} radius={11} /></View>
      <View style={{ flex: 1, gap: 5 }}><Text numberOfLines={1} style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>{plan.name}</Text><Text style={{ color: colors.muted, fontSize: 11, marginTop: 3 }}>{t(plan.category)} · {t('{n} 盏光源', { n: plan.lightCount })}</Text></View>
      <Ionicons name="chevron-forward" size={16} color={colors.muted} />
    </Pressable>) : <EmptyState icon="sparkles-outline" title={t('还没有方案')} description={t('在工作台调好灯光后，保存成方案就能在这里复用')} />}</View>
    <SectionHeader title={t("\u8bd5\u8bd5\u8fd9\u4e9b\u5149\u6548")} action={t("\u66f4\u591a\u6a21\u677f")} onAction={() => router.push('/(tabs)/library')} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 4 }}>
      {templates.slice(0, 4).map((template) => <TemplateCard key={template.id} template={template} compact />)}
    </ScrollView>
  </Page>;
}
