import { Ionicons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { ConfirmDialog } from '@/studio/ConfirmDialog';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, HeaderBack, Page, PrimaryButton } from '@/studio/ui';

export default function UploadProjectsScreen() {
  const store = useStudio();
  const [eligible, setEligible] = React.useState<Set<string>>(new Set());
  const [selected, setSelected] = React.useState<Set<string>>(new Set());
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [deleteTarget, setDeleteTarget] = React.useState<{ id: string; name: string } | null>(null);
  React.useEffect(() => {
    let active = true;
    const load = async () => {
      if (!store.localStore) return;
      const pending = await store.localStore.syncQueue.listPending(store.localStore.workspace.workspaceId);
      const ids = new Set(pending.filter(op => op.kind === 'upsert').map(op => op.projectId));
      for (const project of store.projects) {
        try {
          if ((await store.localStore.syncQueue.status(project.id)).state === 'localOnly') ids.add(project.id);
        } catch { /* Project changed while reading the list. */ }
      }
      if (active) { setEligible(ids); setSelected(current => new Set([...current].filter(id => ids.has(id)))); }
    };
    void load();
    return () => { active = false; };
  }, [store.localStore, store.projects, store.pendingProjectCount]);
  const projects = store.projects.filter(project => eligible.has(project.id));
  const toggle = (id: string) => setSelected(current => {
    const next = new Set(current);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  const upload = async () => {
    if (!selected.size || busy || store.syncBusy) return;
    setBusy(true); setMessage('');
    try {
      await store.uploadNow([...selected]);
      setSelected(new Set());
      setMessage('所选项目已上传到云端。');
    } catch (error) { setMessage(error instanceof Error ? error.message : '上传失败，请稍后重试。'); }
    finally { setBusy(false); }
  };
  return <>
    <Stack.Screen options={{ title: '上传项目', headerLeft: () => <HeaderBack fallback="/(tabs)" /> }} />
    <Page>
      <Text style={{ color: colors.ink, fontSize: 25, fontWeight: '800', marginBottom: 8 }}>选择要上传的项目</Text>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 20, marginBottom: 20 }}>仅显示尚未上传或有本机新修改的项目。删除项目会同时删除云端副本；离线时会在恢复联网后继续删除。</Text>
      {projects.length ? <View style={{ gap: 10, marginBottom: 22 }}>{projects.map(project => <View key={project.id} style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: colors.white, borderRadius: 16, padding: 14, gap: 12 }}>
        <Pressable onPress={() => toggle(project.id)} accessibilityRole="checkbox" accessibilityState={{ checked: selected.has(project.id) }} style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <Ionicons name={selected.has(project.id) ? 'checkbox' : 'square-outline'} size={25} color={colors.ink} />
          <View style={{ flex: 1 }}><Text numberOfLines={1} style={{ color: colors.ink, fontWeight: '700' }}>{project.name}</Text><Text style={{ color: colors.muted, fontSize: 11, marginTop: 3 }}>待上传</Text></View>
        </Pressable>
        <Pressable onPress={() => setDeleteTarget({ id: project.id, name: project.name })} accessibilityRole="button" accessibilityLabel={`删除${project.name}`} hitSlop={10}><Ionicons name="trash-outline" size={20} color={colors.danger} /></Pressable>
      </View>)}</View> : <EmptyState icon="cloud-done-outline" title="没有待上传项目" description="本机项目已经上传，或还没有新修改。" />}
      {message ? <Text accessibilityRole="alert" style={{ color: colors.muted, marginVertical: 16 }}>{message}</Text> : null}
      <View style={{ marginTop: 20 }}><PrimaryButton title={busy ? '正在上传…' : `上传所选项目（${selected.size}）`} disabled={!selected.size || busy || store.syncBusy || !store.isOnline} onPress={() => void upload()} /></View>
      <Pressable onPress={() => router.back()} style={{ alignSelf: 'center', padding: 16 }}><Text style={{ color: colors.muted }}>返回设置</Text></Pressable>
    </Page>
    <ConfirmDialog visible={!!deleteTarget} title="删除这个项目？" description={`“${deleteTarget?.name ?? ''}”将从本机和云端删除。离线时会在联网后继续删除，且无法恢复。`} confirmLabel="删除项目" onCancel={() => setDeleteTarget(null)} onConfirm={() => { const id = deleteTarget?.id; setDeleteTarget(null); if (id) void store.deleteProject(id); }} />
  </>;
}
