import React, { useState } from 'react';
import { Pressable, ScrollView, StatusBar, StyleSheet, Text, View } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import { spatialRelight } from './modules/spatial-relight';
import { EditorView } from './src/features/editor/EditorView';
import { EditorViewModel } from './src/features/editor/EditorViewModel';
import { ProjectListView } from './src/features/project/ProjectListView';
import { ProjectListViewModel } from './src/features/project/ProjectListViewModel';

export default function App() {
  const [screen, setScreen] = useState<'projects' | 'editor'>('projects');
  const [editor] = useState(() => new EditorViewModel(spatialRelight));
  const [projects] = useState(() => new ProjectListViewModel());
  return <SafeAreaProvider><SafeAreaView style={styles.root} edges={['top', 'left', 'right', 'bottom']}>
    <StatusBar barStyle="light-content" />
    {screen === 'editor' ? <EditorView viewModel={editor} onBack={() => setScreen('projects')} /> : <ScrollView contentContainerStyle={styles.content}>
      <View style={styles.hero}><Text style={styles.eyebrow}>RELIGHT</Text><Text style={styles.title}>把光放进真实空间。</Text><Text style={styles.description}>扫描场景，选择平面，自由调整一盏虚拟灯。</Text></View>
      <ProjectListView viewModel={projects} />
      <View style={styles.demo}><Text style={styles.demoTitle}>AR 补光演示</Text><Text style={styles.description}>在支持 ARKit 的 iPhone 上体验相机预览、空间灯光和本机存档。</Text>
        <Pressable accessibilityRole="button" onPress={() => setScreen('editor')} style={({ pressed }) => [styles.cta, pressed && { opacity: 0.75 }]}><Text style={styles.ctaText}>打开演示　↗</Text></Pressable>
      </View>
    </ScrollView>}
  </SafeAreaView></SafeAreaProvider>;
}
const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: '#0D1319' }, content: { padding: 24, gap: 24, maxWidth: 760, width: '100%', alignSelf: 'center' }, hero: { paddingTop: 36, paddingBottom: 20, gap: 18 }, eyebrow: { color: '#D6F28D', fontSize: 13, letterSpacing: 4, fontWeight: '700' }, title: { color: '#F4F2E9', fontSize: 35, fontWeight: '700', lineHeight: 46 }, description: { color: '#A5B3BE', fontSize: 15, lineHeight: 24 }, demo: { borderColor: '#3B4C35', borderWidth: 1, borderRadius: 20, padding: 22, gap: 14 }, demoTitle: { color: '#F4F2E9', fontSize: 22, fontWeight: '600' }, cta: { backgroundColor: '#D6F28D', padding: 16, borderRadius: 12, marginTop: 8 }, ctaText: { color: '#1A2510', textAlign: 'center', fontSize: 16, fontWeight: '600' } });
