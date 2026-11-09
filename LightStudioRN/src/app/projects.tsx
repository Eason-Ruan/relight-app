import { router } from 'expo-router';
import React, { useState } from 'react';
import { Alert, Modal, Pressable, Text, TextInput, View } from 'react-native';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { EmptyState, Page, ProjectCard } from '@/studio/ui';
import { LightingProject } from '@/studio/data';
import { AccountRequiredContent } from '@/studio/account-gate';

export default function ProjectsScreen() {
  const store = useStudio();
  const [query, setQuery] = useState('');
  const [renameTarget, setRenameTarget] = useState<LightingProject | null>(null);
  const [name, setName] = useState('');
  const filtered = store.projects.filter((item) => item.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));

  if (store.guestSession) return <Page><AccountRequiredContent feature="projects" /></Page>;

  function menu(project: LightingProject) {
    Alert.alert(project.name, '项目操作', [
      { text: '继续编辑', onPress: () => router.push({ pathname: '/editor/[id]', params: { id: project.id } }) },
      { text: '重命名', onPress: () => { setRenameTarget(project); setName(project.name); } },
      { text: '复制项目', onPress: () => store.duplicateProject(project.id) },
      { text: '删除项目', style: 'destructive', onPress: () => Alert.alert('删除这个项目？', '删除后无法从本地恢复。', [{ text: '取消', style: 'cancel' }, { text: '删除', style: 'destructive', onPress: () => store.deleteProject(project.id) }]) },
      { text: '取消', style: 'cancel' },
    ]);
  }

  return <>
    <Page>
      <Text style={{ color: colors.muted, fontSize: 13, marginBottom: 18 }}>在这里继续编辑、复制或管理你的布光项目。</Text>
      <TextInput value={query} onChangeText={setQuery} placeholder="搜索项目名称" placeholderTextColor={colors.muted} style={{ backgroundColor: colors.white, color: colors.ink, borderRadius: 13, height: 48, paddingHorizontal: 15, fontSize: 13, marginBottom: 18 }} />
      {filtered.length ? <View style={{ gap: 10 }}>{filtered.map((project) => <ProjectCard key={project.id} project={project} onOpen={() => router.push({ pathname: '/editor/[id]', params: { id: project.id } })} onMenu={() => menu(project)} />)}</View> : <EmptyState icon="search-outline" title={query ? '没有找到项目' : '还没有项目'} description={query ? '试试其他关键词' : '从首页选择素材，开始第一套布光'} />}
    </Page>
    <Modal visible={!!renameTarget} transparent animationType="fade" onRequestClose={() => setRenameTarget(null)}>
      <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.38)', alignItems: 'center', justifyContent: 'center', padding: 28 }}>
        <View style={{ width: '100%', backgroundColor: colors.white, borderRadius: 20, padding: 20 }}>
          <Text style={{ color: colors.ink, fontSize: 18, fontWeight: '700', marginBottom: 15 }}>重命名项目</Text>
          <TextInput autoFocus value={name} onChangeText={setName} placeholder="项目名称" style={{ height: 48, borderRadius: 10, borderWidth: 1, borderColor: colors.line, color: colors.ink, paddingHorizontal: 12 }} />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 25, marginTop: 20 }}>
            <Pressable onPress={() => setRenameTarget(null)}><Text style={{ color: colors.muted, fontWeight: '600' }}>取消</Text></Pressable>
            <Pressable onPress={async () => { if (renameTarget && name.trim()) await store.updateProject(renameTarget.id, { name: name.trim() }); setRenameTarget(null); }}><Text style={{ color: colors.ink, fontWeight: '700' }}>保存</Text></Pressable>
          </View>
        </View>
      </View>
    </Modal>
  </>;
}
