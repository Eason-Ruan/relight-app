import { router } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Modal, Pressable, Text, TextInput, View } from 'react-native';
import { ConfirmDialog } from '@/studio/ConfirmDialog';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, Page, ProjectCard } from '@/studio/ui';
import { LightingProject } from '@/studio/data';
import { useLocale } from '@/studio/i18n';

export default function ProjectsScreen() {
  const { t } = useLocale();
  const store = useStudio();
  const [query, setQuery] = useState('');
  const [renameTarget, setRenameTarget] = useState<LightingProject | null>(null);
  const [menuTarget, setMenuTarget] = useState<LightingProject | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<LightingProject | null>(null);
  const [name, setName] = useState('');
  const filtered = store.projects.filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  function menu(project: LightingProject) { setMenuTarget(project); }

  return <>
    <Page>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 18 }}>{t("\u5728\u8fd9\u91cc\u7ee7\u7eed\u7f16\u8f91\u3001\u590d\u5236\u6216\u7ba1\u7406\u4f60\u7684\u5e03\u5149\u9879\u76ee\u3002")}</Text>
      <TextInput value={query} onChangeText={setQuery} placeholder={t("\u641c\u7d22\u9879\u76ee\u540d\u79f0")} placeholderTextColor={colors.muted} style={{ backgroundColor: colors.white, color: colors.ink, borderRadius: 13, height: 48, paddingHorizontal: 15, fontSize: 13, marginBottom: 18 }} />
      {store.cloudDownloadState === 'loading' ? <Text style={{ color: colors.muted, fontSize: 12, marginBottom: 12 }}>{t('projects.cloudLoading')}</Text> : null}
      {store.cloudDownloadState === 'error' ? <Text style={{ color: colors.danger, fontSize: 12, marginBottom: 12 }}>{t('projects.cloudError')}</Text> : null}
      {filtered.length ? <View style={{ gap: 10 }}>{filtered.map((project) => <ProjectCard key={project.id} project={project} onOpen={() => router.push({ pathname: '/editor/[id]', params: { id: project.id } })} onMenu={() => menu(project)} />)}</View> : <EmptyState icon="search-outline" title={query ? t("没有找到项目") : t("还没有项目")} description={query ? t("试试其他关键词") : t("从首页选择素材，开始第一套布光")} />}
    </Page>
    <Modal visible={!!menuTarget} transparent animationType="fade" onRequestClose={() => setMenuTarget(null)}>
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(16,27,20,0.42)' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="关闭菜单" onPress={() => setMenuTarget(null)} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
        <View style={{ backgroundColor: colors.paper, borderTopLeftRadius: 26, borderTopRightRadius: 26, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 36 }}>
          <View style={{ width: 35, height: 4, borderRadius: 2, backgroundColor: colors.line, alignSelf: 'center', marginBottom: 17 }} />
          <Text numberOfLines={1} style={{ color: colors.ink, fontSize: 19, fontWeight: '800', marginBottom: 16 }}>{menuTarget?.name}</Text>
          <View style={{ backgroundColor: colors.white, borderRadius: 17, overflow: 'hidden' }}>
            {([
              { label: t('继续编辑'), icon: 'create-outline', action: () => router.push({ pathname: '/editor/[id]', params: { id: menuTarget!.id } }) },
              { label: t('重命名'), icon: 'pencil-outline', action: () => { setRenameTarget(menuTarget); setName(menuTarget!.name); } },
              { label: t('复制项目'), icon: 'copy-outline', action: () => store.duplicateProject(menuTarget!.id) },
              { label: t('删除项目'), icon: 'trash-outline', action: () => { const target = menuTarget; setTimeout(() => setDeleteTarget(target), 300); } },
            ] as const).map((item, index) => <Pressable key={item.label} accessibilityRole="button" onPress={() => { item.action(); setMenuTarget(null); }} style={{ height: 56, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 13, borderTopWidth: index ? 1 : 0, borderTopColor: colors.line }}>
              <Ionicons name={item.icon} size={20} color={index === 3 ? colors.danger : colors.ink} />
              <Text style={{ color: index === 3 ? colors.danger : colors.ink, fontSize: 14, fontWeight: '700' }}>{item.label}</Text>
            </Pressable>)}
          </View>
        </View>
      </View>
    </Modal>
    <ConfirmDialog visible={!!deleteTarget} title={t('删除这个项目？')} description={`“${deleteTarget?.name ?? ''}”将从本机和云端删除。离线时会在联网后继续删除，且无法恢复。`} confirmLabel={t('删除项目')} onCancel={() => setDeleteTarget(null)} onConfirm={() => { const id = deleteTarget?.id; setDeleteTarget(null); if (id) void store.deleteProject(id); }} />
    <Modal visible={!!renameTarget} transparent animationType="fade" onRequestClose={() => setRenameTarget(null)}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.38)', alignItems: 'center', justifyContent: 'center', padding: 28 }}>
        <View style={{ width: '100%', backgroundColor: colors.white, borderRadius: 20, padding: 20 }}>
          <Text style={{ color: colors.ink, fontSize: 18, fontWeight: '700', marginBottom: 15 }}>{t("\u91cd\u547d\u540d\u9879\u76ee")}</Text>
          <TextInput autoFocus value={name} onChangeText={setName} placeholder={t("\u9879\u76ee\u540d\u79f0")} style={{ height: 48, borderRadius: 10, borderWidth: 1, borderColor: colors.line, color: colors.ink, paddingHorizontal: 12 }} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 25, marginTop: 20 }}>
            <Pressable onPress={() => setRenameTarget(null)}><Text style={{ color: colors.muted, fontWeight: '600' }}>{t("\u53d6\u6d88")}</Text></Pressable>
            <Pressable onPress={async () => { if (renameTarget && name.trim()) await store.updateProject(renameTarget.id, { name: name.trim() }); setRenameTarget(null); }}><Text style={{ color: colors.ink, fontWeight: '700' }}>{t("\u4fdd\u5b58")}</Text></Pressable>
          </View>
        </View>
      </View>
    </Modal>
  </>;
}
