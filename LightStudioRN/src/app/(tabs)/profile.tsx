import { Ionicons } from '@expo/vector-icons';
import { router } from 'expo-router';
import React from 'react';
import { Pressable, Text, View } from 'react-native';
import { AvatarImage } from '@/studio/AvatarImage';
import { useLocale } from '@/studio/i18n';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { Page, PageTitle, RowButton } from '@/studio/ui';

export default function ProfileScreen() {
  const { t } = useLocale();
  const store = useStudio();
  const signedIn = store.accessMode === 'email';
  const displayName =
    store.accountProfile?.displayName ||
    (store.appleUser?.user.displayName ?? '—');
  const accountType =
    store.cloudProvider === 'email' ? t('security.typeEmail') : t('security.accountType');

  return (
    <Page tab>
      <PageTitle title={t('profile.title')} />
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('profile.edit')}
        onPress={() => {
          if (store.cloudSession?.state === 'signedIn' && store.requireOnline('修改个人资料')) router.push('/profile-edit');
          else if (!signedIn) router.push('/auth');
        }}
        style={{ backgroundColor: colors.white, borderRadius: 19, padding: 17, flexDirection: 'row', gap: 13, alignItems: 'center', marginBottom: 20 }}
      >
        <AvatarImage uri={store.accountProfile?.avatarDataUri} size={52} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 16, fontWeight: '700', color: colors.ink }}>{displayName}</Text>
          <Text style={{ color: colors.muted, fontSize: 12, marginTop: 4 }}>{accountType} · {t('profile.edit')}</Text>
        </View>
        <Ionicons name="chevron-forward" color={colors.muted} size={18} />
      </Pressable>

      <View style={{ borderRadius: 17, overflow: 'hidden', gap: 1, marginBottom: 19 }}>
        <RowButton title={t('profile.projects')} icon="albums-outline" onPress={() => router.push('/projects')} />
        <RowButton title={t('profile.plans')} icon="sparkles-outline" onPress={() => router.push({ pathname: '/(tabs)/library', params: { section: 'plans' } })} />
        <RowButton title={t('profile.favorites')} icon="heart-outline" onPress={() => { if (store.requireOnline('我的收藏')) router.push({ pathname: '/(tabs)/library', params: { section: 'favorites' } }); }} />
      </View>

      <View style={{ borderRadius: 17, overflow: 'hidden', gap: 1, marginBottom: 19 }}>
        <RowButton title={t('profile.settings')} icon="settings-outline" onPress={() => router.push('/settings')} />
      </View>

      <View style={{ borderRadius: 17, overflow: 'hidden', gap: 1, marginBottom: 18 }}>
        <RowButton title={t('profile.help')} icon="help-circle-outline" onPress={() => router.push({ pathname: '/info', params: { kind: 'help' } })} />
        <RowButton title={t('profile.about')} icon="information-circle-outline" onPress={() => router.push('/about')} />
      </View>

      <View style={{ backgroundColor: '#F9EBD3', borderRadius: 13, padding: 14 }}>
        <Text style={{ color: '#755B34', fontSize: 11, lineHeight: 18 }}>{t('profile.syncNote')}</Text>
      </View>
    </Page>
  );
}
