import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Text, View } from 'react-native';
import { colors } from './theme';
import { Page } from './ui';

const features: { icon: React.ComponentProps<typeof Ionicons>['name']; title: string; body: string }[] = [
  { icon: 'camera-outline', title: '预演光影', body: '以相机画面、照片或短视频为素材，预览不同灯位和光线组合的效果。' },
  { icon: 'sunny-outline', title: '调整多盏灯', body: '规划主光、辅光等光源的方向、强弱、色温与柔和程度，找到合适的画面氛围。' },
  { icon: 'albums-outline', title: '查找与复用模板', body: '按场景和风格寻找布光模板，收藏常用方案，也能保存自己的方案供下次使用。' },
  { icon: 'git-compare-outline', title: '对比与摆灯参考', body: '对比原画面与布光效果，再根据灯位参考把方案用于现场摆灯。' },
  { icon: 'save-outline', title: '保存与导出', body: '按项目记录素材和灯光设置，随时继续编辑，并输出画面效果或布光方案。' },
];

export function AboutScreen() {
  return <Page>
    <View style={{ backgroundColor: colors.ink, borderRadius: 24, padding: 24, marginBottom: 24 }}>
      <View style={{ width: 50, height: 50, borderRadius: 16, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center', marginBottom: 19 }}>
        <Ionicons name="sunny" size={27} color={colors.ink} />
      </View>
      <Text style={{ color: colors.white, fontSize: 25, fontWeight: '800', lineHeight: 34 }}>把光，先设计好。</Text>
      <Text style={{ color: '#DDE5DC', fontSize: 13, lineHeight: 21, marginTop: 11 }}>打光助手帮助创作者在手机上预演光线、设计布光方案，并把想要的效果带到拍摄现场。</Text>
    </View>

    <Text style={{ color: colors.ink, fontSize: 19, fontWeight: '800', marginBottom: 13 }}>你可以用它做什么</Text>
    <View style={{ backgroundColor: colors.white, borderRadius: 20, paddingHorizontal: 17, marginBottom: 23 }}>
      {features.map((feature, index) => <View key={feature.title} style={{ flexDirection: 'row', gap: 13, paddingVertical: 17, borderBottomWidth: index === features.length - 1 ? 0 : 1, borderBottomColor: colors.line }}>
        <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: '#F2F3EE', alignItems: 'center', justifyContent: 'center' }}><Ionicons name={feature.icon} size={20} color={colors.ink} /></View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: colors.ink, fontSize: 15, fontWeight: '700' }}>{feature.title}</Text>
          <Text style={{ color: colors.muted, fontSize: 12, lineHeight: 19, marginTop: 5 }}>{feature.body}</Text>
        </View>
      </View>)}
    </View>

    <View style={{ backgroundColor: '#F9EBD3', borderRadius: 18, padding: 19 }}>
      <Text style={{ color: colors.ink, fontSize: 15, fontWeight: '700' }}>适合这些场景</Text>
      <Text style={{ color: '#755B34', fontSize: 12, lineHeight: 20, marginTop: 7 }}>人像摄影、直播与短视频、产品与静物拍摄，以及拍摄前的光影方案沟通。</Text>
    </View>
  </Page>;
}

