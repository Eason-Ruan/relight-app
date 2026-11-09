import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, Page, PageTitle, SectionHeader, TemplateCard } from '@/studio/ui';
import { AccountRequiredContent } from '@/studio/account-gate';

type Section = 'discover' | 'favorites' | 'plans';
const sections: { id: Section; label: string }[] = [
  { id: 'discover', label: '发现' }, { id: 'favorites', label: '我的收藏' }, { id: 'plans', label: '我的方案' },
];
const categories = ['全部', '人像', '直播', '产品'];

export default function LibraryScreen() {
  const store = useStudio();
  const params = useLocalSearchParams<{ section?: string }>();
  const [category, setCategory] = useState('全部');
  const [query, setQuery] = useState('');
  const section: Section = params.section === 'favorites' || params.section === 'plans' ? params.section : 'discover';

  const filtered = store.allTemplates.filter((template) => {
    const sectionMatch = section === 'discover' ? !template.isPersonal && (category === '全部' || template.category === category) : section === 'favorites' ? store.favorites.includes(template.id) : !!template.isPersonal;
    const term = query.trim().toLocaleLowerCase();
    return sectionMatch && (!term || [template.name, template.category, template.summary, ...template.tags].some((value) => value.toLocaleLowerCase().includes(term)));
  });
  const privateSectionForGuest = store.guestSession && section !== 'discover';

  return <Page tab>
    <PageTitle title="资产库" subtitle="找到适合场景的光" />
    {!privateSectionForGuest ? <View style={{ backgroundColor: colors.white, borderRadius: 13, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, marginBottom: 17 }}>
      <Ionicons name="search" size={18} color={colors.muted} />
      <TextInput value={query} onChangeText={setQuery} placeholder="搜索风格、场景或光位" placeholderTextColor={colors.muted} style={{ flex: 1, height: 47, paddingHorizontal: 10, color: colors.ink, fontSize: 13 }} returnKeyType="search" />
      {query ? <Pressable onPress={() => setQuery('')} accessibilityLabel="清除搜索"><Ionicons name="close-circle" size={18} color={colors.muted} /></Pressable> : null}
    </View> : null}
    <View style={{ flexDirection: 'row', backgroundColor: '#E8EBE5', borderRadius: 12, padding: 4, marginBottom: 18 }}>
      {sections.map((item) => <Pressable key={item.id} onPress={() => router.setParams({ section: item.id })} style={{ flex: 1, paddingVertical: 9, backgroundColor: section === item.id ? colors.white : 'transparent', borderRadius: 9, alignItems: 'center' }} accessibilityRole="tab" accessibilityState={{ selected: section === item.id }}><Text style={{ color: section === item.id ? colors.ink : colors.muted, fontWeight: section === item.id ? '700' : '500', fontSize: 12 }}>{item.label}</Text></Pressable>)}
    </View>
    {section === 'discover' ? <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, marginBottom: 21 }}>
      {categories.map((item) => <Pressable key={item} onPress={() => setCategory(item)} style={{ paddingHorizontal: 15, paddingVertical: 9, borderRadius: 18, backgroundColor: category === item ? colors.ink : colors.white }}><Text style={{ color: category === item ? colors.white : colors.ink, fontSize: 12, fontWeight: '600' }}>{item}</Text></Pressable>)}
    </ScrollView> : null}
    {privateSectionForGuest ? <AccountRequiredContent feature={section === 'plans' ? 'plans' : 'favorites'} /> : <>
      <SectionHeader title={section === 'discover' ? '精选模板' : sections.find((item) => item.id === section)!.label} />
      {filtered.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 11 }}>{filtered.map((template) => <View key={template.id} style={{ width: '48%' }}><TemplateCard template={template} /></View>)}</View> : <EmptyState icon={query ? 'search-outline' : 'heart-outline'} title={query ? '没有找到模板' : '这里还没有内容'} description={query ? '试试其他关键词' : '收藏模板或在工作台保存自己的方案'} />}
    </>}
  </Page>;
}
