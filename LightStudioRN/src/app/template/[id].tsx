import { Ionicons } from '@expo/vector-icons';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { ConfirmDialog } from '@/studio/ConfirmDialog';
import { useLocale } from '@/studio/i18n';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, FavoriteButton, Page, PrimaryButton, SceneArtwork } from '@/studio/ui';

export default function TemplateDetailScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const store = useStudio();
  const { t } = useLocale();
  const [showDelete, setShowDelete] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const template = store.getTemplate(id);
  if (!template) return <Page><EmptyState title="模板不存在" description="返回资产库选择其他模板" /></Page>;
  const subject = template.kind === 'cylinder';
  const deleteLabel = subject ? t('删除模板') : '删除方案';
  return <><Page>
    <SceneArtwork styleId={template.style} height={260} radius={21} />
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 7, marginTop: 17, marginBottom: 16 }}>{template.tags.map((tag) => <Text key={tag} style={{ color: colors.muted, backgroundColor: '#EAEDE7', borderRadius: 15, paddingHorizontal: 10, paddingVertical: 6, fontSize: 11 }}>{tag}</Text>)}</View>
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}><Text style={{ color: colors.ink, fontSize: 27, fontWeight: '800' }}>{template.name}</Text><FavoriteButton templateId={id} size={25} /></View>
    <Text style={{ color: colors.muted, lineHeight: 22, fontSize: 13, marginTop: 10, marginBottom: 24 }}>{template.summary}</Text>
    <InfoRow label="适用场景" value={template.category} />
    <InfoRow label="光源配置" value={`${template.lightCount} 盏光源`} />
    {subject ? <InfoRow label={t('类型')} value={t('主体布光模板')} /> :
      <InfoRow label="方案来源" value={template.isPersonal ? '我的方案' : '精选预设'} />}
    {template.lights?.length ? <View style={{ marginTop: 14 }}>
      <Text style={{ color: colors.ink, fontSize: 13, fontWeight: '800', marginBottom: 8 }}>光源参数</Text>
      <View style={{ backgroundColor: colors.white, borderRadius: 14, padding: 14, gap: 8 }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={{ color: colors.muted, fontSize: 12 }}>环境曝光</Text>
          <Text style={{ color: colors.ink, fontSize: 12, fontWeight: '700' }}>{Math.round((template.ambientExposure ?? 0.5) * 100)}%</Text>
        </View>
        {template.lights.map((light, index) => <View key={index} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ color: colors.muted, fontSize: 12 }}>{index === 0 ? '主光' : `辅光 ${index}`} · {light.kind === 'area' ? '面光源' : light.kind === 'spot' ? '聚光灯' : '点光源'}</Text>
          <Text style={{ color: colors.ink, fontSize: 12, fontWeight: '700' }}>{Math.round(light.intensity * 100)}%{light.colorTemperatureK ? ` · ${light.colorTemperatureK}K` : ''}{light.softness !== undefined ? ` · 柔边 ${Math.round(light.softness * 100)}%` : ''}</Text>
        </View>)}
      </View>
    </View> : null}
    {template.isPersonal ? <Pressable onPress={() => setShowDelete(true)} style={{ paddingVertical: 18 }} accessibilityRole="button"><Text style={{ color: colors.danger, fontWeight: '700' }}>{deleteLabel}</Text></Pressable> : null}
    <View style={{ marginTop: 31, gap: 10 }}>
      <PrimaryButton title="在照片项目中使用" icon="image-outline" onPress={() => router.push({ pathname: '/source', params: { templateId: id } })} />
      <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/camera-permission', params: { templateId: id } })} style={({ pressed }) => ({ height: 52, borderRadius: 16, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: pressed ? 0.8 : 1 })}>
        <Text style={{ color: colors.ink, fontSize: 14, fontWeight: '800' }}>在实时相机套用</Text>
        <Ionicons name="arrow-forward" size={16} color={colors.ink} />
      </Pressable>
    </View>
  </Page><ConfirmDialog visible={showDelete} title={subject ? t('删除这个模板？') : '删除这个方案？'} description={`“${template.name}”将从本机和云端删除，无法恢复。`} confirmLabel={deleteLabel} onCancel={() => setShowDelete(false)} onConfirm={() => { setShowDelete(false); void store.deletePlan(template.id).then(() => router.replace('/(tabs)/library')).catch(error => setDeleteError(error instanceof Error ? error.message : '请稍后重试。')); }} />
  <ConfirmDialog visible={!!deleteError} title="删除失败" description={deleteError} confirmLabel="知道了" danger={false} onCancel={() => setDeleteError('')} onConfirm={() => setDeleteError('')} /></>;
}

function InfoRow({ label, value }: { label: string; value: string }) {
  return <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 14, borderBottomWidth: 1, borderBottomColor: colors.line }}><Text style={{ color: colors.muted, fontSize: 13 }}>{label}</Text><Text style={{ color: colors.ink, fontSize: 13, fontWeight: '600' }}>{value}</Text></View>;
}
