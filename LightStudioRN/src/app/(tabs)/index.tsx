import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { MediaSource, templates } from '@/studio/data';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { Page, PageTitle, ProjectCard, SectionHeader, TemplateCard, EmptyState } from '@/studio/ui';

const shortcuts: { source: MediaSource; title: string; icon: React.ComponentProps<typeof Ionicons>['name'] }[] = [
  { source: 'photo', title: '照片布光', icon: 'image-outline' },
  { source: 'camera', title: '实时布光', icon: 'camera-outline' },
];

export default function HomeScreen() {
  const store = useStudio();
  return <Page tab>
    {store.dataError ? <Text style={{color:colors.danger}}>{store.dataError}</Text> : null}
    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
      <PageTitle title="打光助手" subtitle="让每一束光都有方向" />
      <Pressable onPress={() => router.push('/(tabs)/profile')} accessibilityRole="button" accessibilityLabel="个人与设置" style={{ marginBottom: 20 }}><Ionicons name="person-circle-outline" size={27} color={colors.ink} /></Pressable>
    </View>
    <LinearGradient colors={[colors.ink, '#405B4A']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ borderRadius: 22, padding: 21, marginBottom: 18, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: 160, height: 160, borderRadius: 80, backgroundColor: 'rgba(221,251,115,0.13)', right: -30, top: -48 }} />
      <Text style={{ color: colors.gold, fontSize: 10, fontWeight: '800', letterSpacing: 1.7 }}>START A NEW SETUP</Text>
      <Text style={{ color: colors.white, fontSize: 25, fontWeight: '800', marginTop: 13 }}>把光，先设计好。</Text>
      <Text style={{ color: '#D6E0D7', fontSize: 12, marginTop: 8 }}>选择素材，试一套适合你的布光。</Text>
      <Pressable onPress={() => router.push('/source')} style={{ flexDirection: 'row', gap: 8, alignItems: 'center', alignSelf: 'flex-start', backgroundColor: colors.gold, borderRadius: 10, paddingHorizontal: 16, paddingVertical: 10, marginTop: 20 }} accessibilityRole="button">
        <Text style={{ color: colors.ink, fontSize: 12, fontWeight: '800' }}>开始布光</Text><Ionicons name="arrow-forward" size={15} color={colors.ink} />
      </Pressable>
    </LinearGradient>
    <View style={{ flexDirection: 'row', gap: 9, marginBottom: 26 }}>
      {shortcuts.map((item) => <Pressable key={item.source} onPress={() => router.push(item.source === 'camera' ? '/camera-permission' : { pathname: '/source', params: { source: 'photo' } })} style={{ flex: 1, backgroundColor: colors.white, borderRadius: 15, padding: 13, height: 89, justifyContent: 'space-between' }} accessibilityRole="button">
        <Ionicons name={item.icon} size={22} color={colors.ink} /><Text style={{ color: colors.ink, fontWeight: '700', fontSize: 11 }}>{item.title}</Text>
      </Pressable>)}
    </View>
    <SectionHeader title={store.guestSession ? '当前试用' : '最近项目'} action={store.guestSession ? undefined : '查看全部'} onAction={store.guestSession ? undefined : () => router.push('/projects')} />
    {store.guestSession ? <Text style={{ color: colors.muted, fontSize: 11, marginBottom: 10 }}>试用项目仅在本次打开期间保留；登录后可保存和管理。</Text> : null}
    <View style={{ gap: 9, marginBottom: 26 }}>{store.projects.length ? store.projects.slice(0, 2).map((project) => <ProjectCard key={project.id} project={project} onOpen={() => router.push({ pathname: '/editor/[id]', params: { id: project.id } })} />) : <EmptyState title={store.guestSession ? '还没有试用项目' : '还没有项目'} description={store.guestSession ? '选择素材体验布光，登录后可保存项目' : '选择素材开始第一套布光'} />}</View>
    <SectionHeader title="试试这些光效" action="更多模板" onAction={() => router.push('/(tabs)/library')} />
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 10, paddingBottom: 4 }}>
      {templates.slice(0, 4).map((template) => <TemplateCard key={template.id} template={template} compact />)}
    </ScrollView>
  </Page>;
}
