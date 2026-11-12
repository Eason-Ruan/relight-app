import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Image, Pressable, Text, View } from 'react-native';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { Page, PageTitle, RowButton } from '@/studio/ui';
import { openAccountRequired } from '@/studio/account-gate';

export default function ProfileScreen() {
  const store = useStudio();
  const signedIn = store.accessMode === 'apple' || store.accessMode === 'demo' || store.accessMode === 'google';
  return <Page tab>
    <PageTitle title="个人与设置" subtitle="管理你的项目与方案" />
    <View style={{ backgroundColor: colors.white, borderRadius: 19, padding: 17, flexDirection: 'row', gap: 13, alignItems: 'center', marginBottom: 20 }}>
      {store.googleUser?.photo ? <Image source={{ uri: store.googleUser.photo }} style={{ width: 52, height: 52, borderRadius: 26 }} /> : <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}><Ionicons name={signedIn ? 'person' : 'person-outline'} color={colors.gold} size={27} /></View>}
      <View style={{ flex: 1 }}><Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{store.appleUser ? (store.appleUser.user.displayName ?? 'Apple 用户') : store.googleUser?.name ?? store.demoUser ?? (store.guestSession ? '游客' : '本地使用')}</Text><Text style={{ color: colors.muted, fontSize: 12, marginTop: 4 }}>{store.appleUser ? 'Apple 账号 · 服务端已验证' : store.googleUser?.email ?? (store.demoUser ? '体验账号 · 本地演示' : store.guestSession ? '游客试用 · 退出后不保留' : '登录后开始布光')}</Text></View>
      {!signedIn ? <Pressable onPress={() => router.push('/auth')} accessibilityRole="button"><Text style={{ color: colors.ink, fontWeight: '700', fontSize: 12 }}>登录 ›</Text></Pressable> : null}
    </View>
    <View style={{ borderRadius: 17, overflow: 'hidden', gap: 1, marginBottom: 19 }}>
      <RowButton title="我的项目" icon="albums-outline" onPress={() => store.guestSession ? openAccountRequired('projects') : router.push('/projects')} />
      <RowButton title="我的方案" icon="sparkles-outline" onPress={() => store.guestSession ? openAccountRequired('plans') : router.push({ pathname: '/(tabs)/library', params: { section: 'plans' } })} />
      <RowButton title="我的收藏" icon="heart-outline" onPress={() => store.guestSession ? openAccountRequired('favorites') : router.push({ pathname: '/(tabs)/library', params: { section: 'favorites' } })} />
    </View>
    <View style={{ borderRadius: 17, overflow: 'hidden', gap: 1, marginBottom: 18 }}>
      <RowButton title="账号与云备份" icon="cloud-outline" onPress={() => router.push('/cloud')} />
      <RowButton title="权限与设置" icon="settings-outline" onPress={() => router.push({ pathname: '/info', params: { kind: 'permissions' } })} />
      <RowButton title="使用帮助" icon="help-circle-outline" onPress={() => router.push({ pathname: '/info', params: { kind: 'help' } })} />
      <RowButton title="关于打光助手" icon="information-circle-outline" onPress={() => router.push('/about')} />
    </View>
    <View style={{ backgroundColor: '#F9EBD3', borderRadius: 13, padding: 14 }}><Text style={{ color: '#755B34', fontSize: 11, lineHeight: 18 }}>{store.guestSession ? '游客可临时体验布光，试用项目只在本次打开期间保留。登录后可保存项目、收藏和个人方案。' : '本机项目会保存在此设备。Apple 登录启用后，可进入“账号与云备份”为账号工作区的项目开启云备份。本机工作区与账号工作区分开保存。'}</Text></View>
  </Page>;
}
