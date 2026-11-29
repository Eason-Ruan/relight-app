import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Stack } from 'expo-router';
import { AppState, Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import { useLocale } from '@/studio/i18n';
import { type PermissionKey, type PermissionRow, type PermissionState, readPermissions, requestPermission } from '@/studio/permissions';
import { colors } from '@/studio/theme';
import { Page, SectionHeader, HeaderBack } from '@/studio/ui';

function tone(state: PermissionState) {
  if (state === 'granted') return { color: '#42633D', backgroundColor: '#EEF6D7' };
  if (state === 'limited') return { color: '#755B34', backgroundColor: '#F9EBD3' };
  if (state === 'denied') return { color: colors.danger, backgroundColor: '#FBEAE8' };
  return { color: colors.muted, backgroundColor: '#F2F3EE' };
}

export default function PermissionsScreen() {
  const { t } = useLocale();
  const [states, setStates] = React.useState<Record<PermissionKey, PermissionState>>({
    camera: 'unknown',
    photos: 'unknown',
    location: 'unknown',
  });
  const [busyKey, setBusyKey] = React.useState<PermissionKey | null>(null);

  const rows: PermissionRow[] = [
    { key: 'camera', title: t('permissions.camera.title'), description: t('permissions.camera.desc'), icon: 'camera-outline' },
    { key: 'photos', title: t('permissions.photos.title'), description: t('permissions.photos.desc'), icon: 'images-outline' },
    { key: 'location', title: t('permissions.location.title'), description: t('permissions.location.desc'), icon: 'location-outline' },
  ];

  React.useEffect(() => {
    let active = true;
    const sync = () => {
      void readPermissions().then((next) => {
        if (active) setStates(next);
      });
    };
    sync();
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') sync();
    });
    return () => {
      active = false;
      subscription.remove();
    };
  }, []);

  const onPress = async (key: PermissionKey) => {
    // 已明确拒绝后系统不会再弹窗，只能引导去设置；其余情况才发起系统请求。
    if (states[key] === 'denied') {
      await Linking.openSettings();
      return;
    }
    setBusyKey(key);
    try {
      const next = await requestPermission(key);
      setStates((previous) => ({ ...previous, [key]: next }));
    } catch {
      setStates((previous) => ({ ...previous, [key]: 'unknown' }));
    } finally {
      setBusyKey(null);
      void readPermissions().then(setStates);
    }
  };

  return (
    <Page>
      <Stack.Screen options={{ title: t('permissions.title'), headerLeft: () => <HeaderBack /> }} />
      <View style={[styles.card, { marginTop: 4 }]}>
        {rows.map((row) => {
          const state = states[row.key];
          const palette = tone(state);
          const busy = busyKey === row.key;
          const hint =
            state === 'granted' || state === 'limited'
              ? t('permissions.hint.granted')
              : state === 'denied'
                ? t('permissions.hint.denied')
                : t('permissions.hint.request');
          return (
            <Pressable
              key={row.key}
              accessibilityRole="button"
              accessibilityLabel={`${row.title}，${t(`permissions.state.${state}`)}，${hint}`}
              accessibilityState={{ disabled: busy }}
              disabled={busy}
              onPress={() => void onPress(row.key)}
              style={({ pressed }) => [styles.row, (pressed || busy) && { opacity: 0.7 }]}
            >
              <View style={styles.rowIcon}>
                <Ionicons name={row.icon} size={19} color={colors.ink} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.rowTitle}>{row.title}</Text>
                <Text style={styles.rowDescription}>{row.description}</Text>
              </View>
              <View style={{ alignItems: 'flex-end', gap: 5 }}>
                <View style={[styles.pill, { backgroundColor: palette.backgroundColor }]}>
                  <Text style={[styles.pillText, { color: palette.color }]}>
                    {busy ? t('common.loading') : t(`permissions.state.${state}`)}
                  </Text>
                </View>
                <Ionicons name={state === 'denied' ? 'open-outline' : 'chevron-forward'} size={14} color={colors.muted} />
              </View>
            </Pressable>
          );
        })}
      </View>
      <Text style={styles.footnote}>{t('permissions.note')}</Text>

      <View style={{ height: 18 }} />
      <SectionHeader title={t('permissions.why.title')} />
      <View style={styles.card}>
        <Text style={styles.whyText}>{t('permissions.why.body')}</Text>
      </View>
    </Page>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: 17, overflow: 'hidden' as const, marginBottom: 2 },
  row: { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, paddingHorizontal: 15, paddingVertical: 14 },
  rowIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: '#F2F3EE', alignItems: 'center' as const, justifyContent: 'center' as const },
  rowTitle: { color: colors.ink, fontSize: 14, fontWeight: '600' as const },
  rowDescription: { color: colors.muted, fontSize: 11, lineHeight: 16, marginTop: 3 },
  pill: { borderRadius: 20, paddingHorizontal: 9, paddingVertical: 4 },
  pillText: { fontSize: 11, fontWeight: '700' as const },
  footnote: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 8 },
  whyText: { color: colors.muted, fontSize: 12, lineHeight: 20, padding: 16 },
});
