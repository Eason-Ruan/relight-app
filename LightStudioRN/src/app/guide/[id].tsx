import { useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Text, View } from 'react-native';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { Page } from '@/studio/ui';
import { AccountRequiredContent } from '@/studio/account-gate';

export default function GuideScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const store = useStudio();
  const project = store.getProject(id);
  if (!project) return store.guestSession ? <Page><AccountRequiredContent feature="projects" /></Page> : <Page><Text style={{ color: colors.muted }}>项目不存在</Text></Page>;
  return <Page>
    <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 20, marginBottom: 18 }}>按当前虚拟方案摆放实体灯具。示意图只提供相对方向。</Text>
    <View style={{ height: 253, borderRadius: 20, backgroundColor: '#E8EBE5', marginBottom: 23, alignItems: 'center', paddingTop: 28 }}>
      <View style={{ flexDirection: 'row', width: '100%', justifyContent: 'space-around' }}><Node title="主光" bg={colors.gold} /><Node title="辅光" bg="#82B5A3" /></View>
      <View style={{ marginTop: 16 }}><Node title="人物" bg={colors.ink} /></View>
      <View style={{ marginTop: 13, backgroundColor: colors.ink, borderRadius: 8, paddingHorizontal: 18, paddingVertical: 8 }}><Text style={{ color: colors.white, fontSize: 11, fontWeight: '700' }}>相机</Text></View>
    </View>
    <Step n={1} title="放置主光" detail="放在人物左前方，略高于眼睛，先确定面部主要明暗关系。" />
    <Step n={2} title="加入辅光" detail="放在右前方，亮度低于主光，轻轻提亮阴影。" />
    <View style={{ padding: 14, borderRadius: 12, backgroundColor: '#F9EBD3' }}><Text style={{ color: '#755B34', fontSize: 11, lineHeight: 18 }}>当前项目有 {project?.lightCount ?? 1} 盏光源。没有 AR 距离校准时，只显示方向和高低，不显示精确厘米数。</Text></View>
  </Page>;
}

function Node({ title, bg }: { title: string; bg: string }) { return <View style={{ width: 55, height: 55, borderRadius: 28, backgroundColor: bg, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.white, fontSize: 11, fontWeight: '700' }}>{title}</Text></View>; }
function Step({ n, title, detail }: { n: number; title: string; detail: string }) { return <View style={{ backgroundColor: colors.white, borderRadius: 15, padding: 15, flexDirection: 'row', gap: 12, marginBottom: 11 }}><View style={{ width: 28, height: 28, borderRadius: 14, backgroundColor: '#FAE5C2', alignItems: 'center', justifyContent: 'center' }}><Text style={{ fontWeight: '700', color: colors.ink }}>{n}</Text></View><View style={{ flex: 1 }}><Text style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>{title}</Text><Text style={{ color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 5 }}>{detail}</Text></View></View>; }
