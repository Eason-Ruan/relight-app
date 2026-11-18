import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors } from './theme';
import { Page } from './ui';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const steps: { number: string; title: string; body: string }[] = [
  { number: '01', title: '选择素材', body: '从首页点“导入图片”选一张照片，或点“实时相机”直接预览现场画面。' },
  { number: '02', title: '设计灯光', body: '在工作台添加光源，拖动灯位并调整亮度、颜色等参数。实时布光时先缓慢移动手机建立空间追踪，再轻点画面放置灯光。支持前置空间追踪的 iPhone 可翻转摄像头；切换后需要重新放灯。' },
  { number: '03', title: '保存或导出', body: '照片布光会自动保存为项目，可继续编辑；也能单独保存灯光方案或导出照片。实时相机可保存可跨场景套用的方案，拍照和无声录像直接存入相册。' },
];

const savedItems: { icon: IconName; title: string; body: string }[] = [
  { icon: 'folder-open-outline', title: '项目', body: '保留素材、灯位和编辑记录。从首页“我的项目”进入，继续上次的布光。' },
  { icon: 'sparkles-outline', title: '灯光方案', body: '只保留灯光配置，方便下次套用。首页“最近方案”显示最新 3 条，全部方案在“资产库”查看。' },
  { icon: 'images-outline', title: '效果照片', body: '导出后保存在手机的系统相册，不会因为删除项目而从相册消失。' },
];

function SectionTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return <View style={{ marginBottom: 13 }}>
    <Text style={{ color: colors.ink, fontSize: 19, fontWeight: '800' }}>{title}</Text>
    {subtitle ? <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 19, marginTop: 5 }}>{subtitle}</Text> : null}
  </View>;
}

export function HelpScreen() {
  return <Page>
    <View style={{ backgroundColor: colors.ink, borderRadius: 23, padding: 23, marginBottom: 27, overflow: 'hidden' }}>
      <View style={{ position: 'absolute', width: 140, height: 140, borderRadius: 70, right: -35, top: -50, backgroundColor: 'rgba(221,251,115,0.12)' }} />
      <View style={{ width: 43, height: 43, borderRadius: 14, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="sunny-outline" size={24} color={colors.ink} />
      </View>
      <Text style={{ color: colors.white, fontSize: 24, lineHeight: 32, fontWeight: '800', marginTop: 18 }}>从一张照片，开始设计光。</Text>
      <Text style={{ color: '#D8E2D8', fontSize: 12, lineHeight: 20, marginTop: 8 }}>照片项目自动保存；完成布光后可以保存方案或导出照片。</Text>
    </View>

    <SectionTitle title="三步开始布光" />
    <View style={{ gap: 10, marginBottom: 29 }}>
      {steps.map((step) => <View key={step.number} style={{ backgroundColor: colors.white, borderRadius: 18, padding: 17, borderWidth: 1, borderColor: colors.line, flexDirection: 'row', gap: 13 }}>
        <Text style={{ color: colors.success, fontSize: 15, fontWeight: '800', marginTop: 1 }}>{step.number}</Text>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.ink, fontSize: 15, fontWeight: '800' }}>{step.title}</Text>
          <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 19, marginTop: 6 }}>{step.body}</Text>
        </View>
      </View>)}
    </View>

    <SectionTitle title="保存后在哪里找？" />
    <View style={{ backgroundColor: colors.white, borderRadius: 19, paddingHorizontal: 17, marginBottom: 29, borderWidth: 1, borderColor: colors.line }}>
      {savedItems.map((item, index) => <View key={item.title} style={{ flexDirection: 'row', gap: 13, paddingVertical: 17, borderBottomWidth: index === savedItems.length - 1 ? 0 : 1, borderBottomColor: colors.line }}>
        <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: '#F0F3EB', alignItems: 'center', justifyContent: 'center' }}><Ionicons name={item.icon} size={19} color={colors.ink} /></View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>{item.title}</Text>
          <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 19, marginTop: 5 }}>{item.body}</Text>
        </View>
      </View>)}
    </View>

    <SectionTitle title="本机与云端" subtitle="登录后，已有的云端项目、方案和收藏会自动下载到本机。" />
    <View style={{ backgroundColor: '#EAF0E5', borderRadius: 18, padding: 18, marginBottom: 27 }}>
      <Text style={{ color: colors.ink, fontSize: 13, lineHeight: 21 }}>新建或修改的项目先保存在本机。需要备份时，打开“权限与设置 → 选择项目上传”，勾选要上传的项目。自己的方案和收藏可在“账号与安全”上传。</Text>
      <View style={{ height: 1, backgroundColor: '#D8E2D5', marginVertical: 13 }} />
      <Text style={{ color: colors.success, fontSize: 12, lineHeight: 19 }}>断网时仍可编辑本机项目和方案；收藏、账号资料及上传操作需要联网。重新联网后，记得上传本机改动。</Text>
    </View>

    <View style={{ flexDirection: 'row', gap: 10 }}>
      <Pressable accessibilityRole="button" onPress={() => router.push('/source')} style={({ pressed }) => ({ flex: 1, minHeight: 49, borderRadius: 14, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
        <Text style={{ color: colors.white, fontSize: 13, fontWeight: '800' }}>开始布光</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => router.push('/projects')} style={({ pressed }) => ({ flex: 1, minHeight: 49, borderRadius: 14, backgroundColor: colors.white, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}>
        <Text style={{ color: colors.ink, fontSize: 13, fontWeight: '800' }}>查看我的项目</Text>
      </Pressable>
    </View>
  </Page>;
}
