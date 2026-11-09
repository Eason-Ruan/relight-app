import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { colors } from './theme';

export type AccountFeature = 'projects' | 'plans' | 'favorites';
export type AccountGateContext = { templateId?: string; projectId?: string };

const copy: Record<AccountFeature, string> = {
  projects: '登录或注册后即可查看、继续编辑和管理你的项目。',
  plans: '登录或注册后即可保存并查看自己的布光方案。',
  favorites: '登录或注册后即可收藏模板，并在“我的收藏”中查看。',
};

export function openAccountRequired(feature: AccountFeature, context: AccountGateContext = {}) {
  router.push({ pathname: '/auth-required', params: { feature, ...context } });
}

export function AccountRequiredContent({ feature, context = {} }: { feature: AccountFeature; context?: AccountGateContext }) {
  const description = context.projectId
    ? feature === 'plans' ? '登录后会回到当前编辑页，你可以把布光保存为自己的方案。' : '登录后会保留当前试用项目，你可以继续编辑和管理。'
    : context.templateId ? '登录后会回到这个模板，你可以继续收藏。' : copy[feature];
  function openAuth(mode: 'login' | 'register') {
    router.push({ pathname: '/auth', params: { mode, returnTo: feature, ...context } });
  }

  return <View style={{ backgroundColor: colors.white, borderRadius: 24, padding: 25, alignItems: 'center', marginTop: 24, borderWidth: 1, borderColor: colors.line }}>
    <View style={{ width: 68, height: 68, borderRadius: 22, backgroundColor: '#F9EBD3', alignItems: 'center', justifyContent: 'center', marginBottom: 18 }}><Ionicons name="lock-closed-outline" size={31} color={colors.ink} /></View>
    <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>仅支持登录后使用</Text>
    <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 21, textAlign: 'center', marginTop: 10, marginBottom: 26 }}>{description}</Text>
    <Pressable onPress={() => openAuth('login')} accessibilityRole="button" style={({ pressed }) => ({ width: '100%', height: 50, borderRadius: 14, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.8 : 1 })}><Text style={{ color: colors.white, fontSize: 15, fontWeight: '700' }}>登录</Text></Pressable>
    <Pressable onPress={() => openAuth('register')} accessibilityRole="button" style={({ pressed }) => ({ width: '100%', height: 50, borderRadius: 14, borderWidth: 1, borderColor: colors.line, alignItems: 'center', justifyContent: 'center', marginTop: 10, opacity: pressed ? 0.7 : 1 })}><Text style={{ color: colors.ink, fontSize: 15, fontWeight: '700' }}>注册</Text></Pressable>
  </View>;
}
