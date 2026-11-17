import { Stack, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { Text, View } from 'react-native';
import { AboutScreen } from '@/studio/about';
import { colors } from '@/studio/theme';
import { Page } from '@/studio/ui';

const content: Record<string, { title: string; body: string }> = {
  permissions: { title: '权限与设置', body: '使用实时布光时会请求相机权限；拒绝后可前往系统设置开启，也可改用照片布光。' },
  help: { title: '使用帮助', body: '新建项目后，可以套用模板、调整亮度与色温、查看灯位，再保存或导出。项目可在“我的项目”里继续编辑。' },
};

export default function InfoScreen() {
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  const item = content[kind ?? ''] ?? content.help;
  return <>
    <Stack.Screen options={{ title: kind === 'about' ? '关于打光助手' : item.title }} />
    {kind === 'about' ? <AboutScreen /> : <Page><View style={{ backgroundColor: colors.white, borderRadius: 18, padding: 20 }}><Text style={{ color: colors.ink, fontSize: 20, fontWeight: '700' }}>{item.title}</Text><Text style={{ color: colors.muted, fontSize: 13, lineHeight: 21, marginTop: 12 }}>{item.body}</Text></View></Page>}
  </>;
}
