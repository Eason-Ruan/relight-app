import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Pressable, Text, TextInput, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, Page, PageTitle, TemplateCard } from '@/studio/ui';
import { useLocale } from '@/studio/i18n';

type Section = 'favorites' | 'plans';
const sections: { id: Section; label: string }[] = [
  { id: 'plans', label: '我的模板' }, { id: 'favorites', label: '我的收藏' },
];

export default function LibraryScreen() {
  const { t } = useLocale();
  const store = useStudio();
  const params = useLocalSearchParams<{ section?: string }>();
  const [query, setQuery] = useState('');
  const section: Section = params.section === 'favorites' ? 'favorites' : 'plans';
  const term = query.trim().toLocaleLowerCase();
  const filtered = store.subjectTemplates.filter(template =>
    (section === 'plans' || store.favorites.includes(template.id)) &&
    template.name.toLocaleLowerCase().includes(term)
  );
  return <Page tab>
    <PageTitle title={t('资产库')} subtitle={t('主体布光模板')} />
    <View style={{ backgroundColor: colors.white, borderRadius: 13, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 13, marginBottom: 17 }}>
      <Ionicons name="search" size={18} color={colors.muted} />
      <TextInput value={query} onChangeText={setQuery} placeholder={t('搜索模板名称')} placeholderTextColor={colors.muted} style={{ flex: 1, height: 47, paddingHorizontal: 10, color: colors.ink, fontSize: 13 }} returnKeyType="search" />
      {query ? <Pressable onPress={() => setQuery('')} accessibilityLabel={t("\u6e05\u9664\u641c\u7d22")}><Ionicons name="close-circle" size={18} color={colors.muted} /></Pressable> : null}
    </View>
    <View style={{ flexDirection: 'row', backgroundColor: '#E8EBE5', borderRadius: 12, padding: 4, marginBottom: 18 }}>
      {sections.map((item) => <Pressable key={item.id} onPress={() => { if (item.id !== 'favorites' || store.requireOnline(t('我的收藏'))) router.setParams({ section: item.id }); }} style={{ flex: 1, paddingVertical: 9, backgroundColor: section === item.id ? colors.white : 'transparent', borderRadius: 9, alignItems: 'center' }} accessibilityRole="tab" accessibilityState={{ selected: section === item.id, disabled: item.id === 'favorites' && !store.isOnline }}><Text style={{ color: section === item.id ? colors.ink : colors.muted, fontWeight: section === item.id ? '700' : '500', fontSize: 12 }}>{t(item.label)}</Text></Pressable>)}
    </View>
    {section === 'favorites' && !store.isOnline ? <EmptyState icon="cloud-offline-outline" title={t('离线时无法使用收藏')} description={t('恢复联网后即可查看和管理云端收藏')} /> : filtered.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 11 }}>{filtered.map((template) => <View key={template.id} style={{ width: '48%' }}><TemplateCard template={template} /></View>)}</View> : <EmptyState icon={query ? 'search-outline' : 'heart-outline'} title={query ? t('没有找到模板') : t(section === 'favorites' ? '还没有收藏的模板' : '还没有主体布光模板')} description={query ? t('试试其他关键词') : t(section === 'favorites' ? '收藏主体布光模板后会显示在这里' : '在工作台的灯光管理里，点击「存为主体布光模板」')} />}
  </Page>;
}
