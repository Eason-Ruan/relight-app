import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ConfirmDialog } from '@/studio/ConfirmDialog';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, FavoriteButton, Page, PrimaryButton, SceneArtwork } from '@/studio/ui';

export default function TemplateDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const store = useStudio();
  const [showDelete, setShowDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const template = store.getTemplate(id);
  if (!template) return <Page><EmptyState title="模板不存在" description="返回资产库选择其他模板" /></Page>;
  return <><Page>
    <SceneArtwork styleId={template.style} height={260} radius={21} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 17, marginBottom: 16 }}>{template.tags.map((tag) => <Text key={tag} style={{ color: colors.muted, backgroundColor: '#EAEDE7', borderRadius: 15, paddingHorizontal: 10, paddingVertical: 6, fontSize: 11 }}>{tag}</Text>)}</View>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><Text style={{ color: colors.ink, fontSize: 27, fontWeight: '800' }}>{template.name}</Text><FavoriteButton templateId={id} size={25} /></View>
    <Text style={{ color: colors.muted, lineHeight: 22, fontSize: 13, marginTop: 10, marginBottom: 24 }}>{template.summary}</Text>
    <InfoRow label="适用场景" value={template.category} />
    <InfoRow label="光源配置" value={`${template.lightCount} 盏光源`} />
    <InfoRow label="方案来源" value={template.isPersonal ? '我的方案' : '精选预设'} />
    {template.isPersonal ? <Pressable onPress={() => setShowDelete(true)} style={{ paddingVertical: 18 }} accessibilityRole="button"><Text style={{ color: colors.danger, fontWeight: '700' }}>删除方案</Text></Pressable> : null}
    <View style={{ marginTop: 31 }}><PrimaryButton title="使用此模板新建项目" icon="arrow-forward" onPress={() => router.push({ pathname: '/source', params: { templateId: id } })} /></View>
  </Page><ConfirmDialog visible={showDelete} title="删除这个方案？" description={`“${template.name}”将从本机和云端删除，无法恢复。`} confirmLabel="删除方案" onCancel={() => setShowDelete(false)} onConfirm={() => { setShowDelete(false); void store.deletePlan(template.id).then(() => router.replace('/(tabs)/library')).catch(error => setDeleteError(error instanceof Error ? error.message : '请稍后重试。')); }} />
  <ConfirmDialog visible={!!deleteError} title="删除失败" description={deleteError} confirmLabel="知道了" danger={false} onCancel={() => setDeleteError('')} onConfirm={() => setDeleteError('')} /></>;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line }}><Text style={{ color: colors.muted, fontSize: 13 }}>{label}</Text><Text style={{ color: colors.ink, fontSize: 13, fontWeight: '600' }}>{value}</Text></View>;
}
