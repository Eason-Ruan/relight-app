import React, { useSyncExternalStore } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { ProjectListViewModel } from '../../viewmodels/project/ProjectListViewModel';

export function ProjectListView({ viewModel }: { viewModel: ProjectListViewModel }) {
  const state = useSyncExternalStore(viewModel.subscribe, viewModel.getSnapshot, viewModel.getSnapshot);
  return <View style={styles.card}>
    <Text style={styles.title}>我的项目</Text>
    <Text style={styles.message}>{state.message}</Text>
    {state.projects?.map((project) => <View style={styles.project} key={project.projectId}>
      <Text style={styles.title}>{project.name}</Text><Text style={styles.message}>{project.sourceAssetId ? '素材项目' : '空间项目'}</Text>
    </View>)}
  </View>;
}
const styles = StyleSheet.create({ card: { backgroundColor: '#182027', padding: 22, borderRadius: 20, gap: 12 }, title: { color: '#F4F2E9', fontSize: 20, fontWeight: '600' }, message: { color: '#A5B3BE', lineHeight: 23, fontSize: 15 }, project: { paddingVertical: 12 } });
