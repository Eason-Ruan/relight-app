import { router, useFocusEffect } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Modal, Pressable, Text, TextInput, View , Alert} from 'react-native';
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
  const [sort, setSort] = useState<'newest' | 'oldest'>('newest');
  const [refreshing, setRefreshing] = useState(false);
  const [notice, setNotice] = useState('');
  const filtered = store.projects
    .filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
    .sort((a, b) => (sort === 'newest'
      ? b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)
      : a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)));

  const refresh = async () => {
    if (refreshing) return;
    lastCheck.current = Date.now();
    setRefreshing(true);
    setNotice(t('projects.refreshing'));
    try {
      const updated = await store.refreshCloudProjects();
      setNotice(updated > 0 ? t('projects.refreshDone', { n: updated }) : t('projects.upToDate'));
    } catch (error) {
      setNotice(error instanceof Error ? error.message : t('projects.refreshFailed'));
    } finally {
      setRefreshing(false);
    }
  };

  // 每次进入「我的项目」都检查一次云端是否有新上传的项目。
  // 依赖用 ref 拿最新值，避免 store 每次重建导致重复触发。
  const storeRef = React.useRef(store);
  const tRef = React.useRef(t);
  React.useEffect(() => {
    storeRef.current = store;
    tRef.current = t;
  }, [store, t]);
  const lastCheck = React.useRef(0);
  useFocusEffect(React.useCallback(() => {
    const now = Date.now();
    if (now - lastCheck.current < 20000) return;
    lastCheck.current = now;
    let active = true;
    void (async () => {
      try {
        const updated = await storeRef.current.refreshCloudProjects();
        if (active && updated > 0) setNotice(tRef.current('projects.refreshDone', { n: updated }));
      } catch {
        // 离线、正在同步或未登录时静默跳过，避免每次进页面都弹错误。
      }
    })();
    return () => { active = false; };
  }, []));

  function menu(project: LightingProject) { setMenuTarget(project); }

  return <>
    <Page>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 18 }}>{t("\u5728\u8fd9\u91cc\u7ee7\u7eed\u7f16\u8f91\u3001\u590d\u5236\u6216\u7ba1\u7406\u4f60\u7684\u5e03\u5149\u9879\u76ee\u3002")}</Text>
      <View style={{ flexDirection: 'row', gap: 9, marginBottom: 12 }}>
        <TextInput value={query} onChangeText={setQuery} placeholder={t("\u641c\u7d22\u9879\u76ee\u540d\u79f0")} placeholderTextColor={colors.muted} style={{ flex: 1, backgroundColor: colors.white, color: colors.ink, borderRadius: 13, height: 48, paddingHorizontal: 15, fontSize: 13 }} />
        <Pressable accessibilityRole="button" accessibilityLabel={t('projects.refresh')} disabled={refreshing} onPress={() => void refresh()} style={({ pressed }) => [{ width: 48, height: 48, borderRadius: 13, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }, (pressed || refreshing) && { opacity: 0.6 }]}>
          <Ionicons name="refresh" size={20} color={colors.ink} />
        </Pressable>
      </View>

      <View style={{ flexDirection: 'row', gap: 8, marginBottom: 14 }}>
        {(['newest', 'oldest'] as const).map((option) => <Pressable key={option} accessibilityRole="button" accessibilityState={{ selected: sort === option }} onPress={() => setSort(option)} style={{ paddingHorizontal: 13, paddingVertical: 7, borderRadius: 16, backgroundColor: sort === option ? colors.ink : colors.white }}>
          <Text style={{ color: sort === option ? colors.white : colors.ink, fontSize: 12, fontWeight: '600' }}>{option === 'newest' ? t('projects.sortNewest') : t('projects.sortOldest')}</Text>
        </Pressable>)}
      </View>

      {notice ? <Text accessibilityRole="alert" style={{ color: colors.muted, fontSize: 12, marginBottom: 12 }}>{notice}</Text> : null}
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
              { label: t('继续编辑'), icon: 'create-outline', danger: false, action: () => router.push({ pathname: '/editor/[id]', params: { id: menuTarget!.id } }) },
              { label: t('重命名'), icon: 'pencil-outline', danger: false, action: () => { setRenameTarget(menuTarget); setName(menuTarget!.name); } },
              { label: t('复制项目'), icon: 'copy-outline', danger: false, action: () => store.duplicateProject(menuTarget!.id) },
              ...(menuTarget?.cloud ? [{ label: t('改为仅本地'), icon: 'cloud-offline-outline' as const, danger: false, action: () => { Alert.alert(t('改为仅本地？'), t('云端副本会被删除，项目保留在本机。'), [{ text: t('取消'), style: 'cancel' }, { text: t('确定'), style: 'destructive', onPress: () => { void store.makeProjectLocal(menuTarget!.id); } }]); } }] : []),
              { label: t('删除项目'), icon: 'trash-outline', danger: true, action: () => { const target = menuTarget; setTimeout(() => setDeleteTarget(target), 300); } },
            ] as const).map((item, index) => <Pressable key={item.label} accessibilityRole="button" onPress={() => { item.action(); if (item.label !== t('改为仅本地')) setMenuTarget(null); }} style={{ height: 56, paddingHorizontal: 18, flexDirection: 'row', alignItems: 'center', gap: 13, borderTopWidth: index ? 1 : 0, borderTopColor: colors.line }}>
              <Ionicons name={item.icon} size={20} color={item.danger ? colors.danger : colors.ink} />
              <Text style={{ color: item.danger ? colors.danger : colors.ink, fontSize: 14, fontWeight: '700' }}>{item.label}</Text>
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
