import { Ionicons } from '@expo/vector-icons';
import { Stack, router, type Href } from 'expo-router';
import React from 'react';
import { Alert, Linking, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { clearCache, formatBytes, readCacheBytes } from '@/studio/cache';
import { maskEmail } from '@/studio/format';
import { useLocale, type LocalePreference } from '@/studio/i18n';
import { countGranted, readPermissions, type PermissionKey, type PermissionState } from '@/studio/permissions';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { Page, SectionHeader, SettingRow, HeaderBack } from '@/studio/ui';

const emptyStates: Record<PermissionKey, PermissionState> = { camera: 'unknown', photos: 'unknown', location: 'unknown' };

export default function SettingsScreen() {
  const { t, preference, locale, setPreference } = useLocale();
  const store = useStudio();
  const [permissions, setPermissions] = React.useState<Record<PermissionKey, PermissionState>>(emptyStates);
  const [cacheSize, setCacheSize] = React.useState<number | null>(null);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [cloudMessage, setCloudMessage] = React.useState('');

  React.useEffect(() => {
    let active = true;
    void readPermissions().then((next) => {
      if (active) setPermissions(next);
    });
    void Promise.resolve().then(() => {
      if (active) setCacheSize(readCacheBytes());
    });
    return () => {
      active = false;
    };
  }, []);

  const email = store.cloudSession?.state === 'signedIn' ? store.cloudSession.email ?? store.accountProfile?.email : store.accountProfile?.email;
  const granted = countGranted(permissions);
  const summary = t('settings.permissionsSummary', { granted, off: 3 - granted });
  const languageLabel =
    preference === 'system'
      ? `${t('language.system')} · ${t(`language.${localeKey(locale)}` as 'language.en')}`
      : t(`language.${localeKey(preference)}` as 'language.en');

  const onClearCache = () => {
    if (cacheSize === null) return;
    Alert.alert(t('settings.cache'), t('settings.cacheDialog', { size: formatBytes(cacheSize) }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('settings.cacheClear'),
        style: 'destructive',
        onPress: () => {
          clearCache();
          setCacheSize(readCacheBytes());
        },
      },
    ]);
  };
  const resolve = async (opId: string, resolution: 'local' | 'remote') => {
    setCloudMessage('');
    try {
      await store.resolveConflict(opId, resolution);
      setCloudMessage(resolution === 'local' ? t('settings.keepLocalDone') : t('settings.useCloudDone'));
    } catch (error) {
      setCloudMessage(error instanceof Error ? error.message : t('settings.uploadFailed'));
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: t('settings.title'), headerLeft: () => <HeaderBack /> }} />
      <Page>
        <SectionHeader title={t('settings.localCloud')} />
        <View style={[styles.card, styles.cardTop]}>
          <View style={styles.syncSummary}>
            <Ionicons name="phone-portrait-outline" size={21} color={colors.ink} />
            <View style={{ flex: 1 }}>
              <Text style={styles.syncTitle}>{t('settings.localSaved')}</Text>
              <Text style={styles.syncDetail}>{t('settings.pending', { n: store.pendingProjectCount, plans: store.pendingLibrary ? 1 : 0 })}</Text>
              {store.lastUploadAt ? <Text style={styles.syncDetail}>{t('settings.lastUpload', { time: new Date(store.lastUploadAt).toLocaleString() })}</Text> : null}
            </View>
          </View>
          <SettingRow icon="cloud-upload-outline" title="选择项目上传" onPress={() => router.push('/upload-projects' as Href)} />
        </View>
        <Text style={styles.footnote}>{t('settings.syncHint')}</Text>
        {cloudMessage ? <Text accessibilityRole="alert" style={styles.cloudMessage}>{cloudMessage}</Text> : null}
        {store.conflicts.length ? <>
          <SectionHeader title={t('settings.conflicts')} />
          {store.conflicts.map((conflict) => <View key={conflict.opId} style={[styles.card, styles.conflictCard]}>
            <Text style={styles.syncTitle}>{store.projects.find(project => project.id === conflict.projectId)?.name ?? t('settings.unknownProject')}</Text>
            <Text style={styles.syncDetail}>{t('settings.conflictHint')}</Text>
            <View style={styles.conflictActions}>
              <Pressable accessibilityRole="button" disabled={store.syncBusy} onPress={() => void resolve(conflict.opId, 'local')} style={styles.conflictButton}><Text style={styles.conflictButtonText}>{t('settings.keepLocal')}</Text></Pressable>
              <Pressable accessibilityRole="button" disabled={store.syncBusy} onPress={() => Alert.alert(t('settings.useCloud'), t('settings.useCloudConfirm'), [
                { text: t('common.cancel'), style: 'cancel' },
                { text: t('common.confirm'), style: 'destructive', onPress: () => void resolve(conflict.opId, 'remote') },
              ])} style={styles.conflictButton}><Text style={styles.conflictButtonText}>{t('settings.useCloud')}</Text></Pressable>
            </View>
          </View>)}
        </> : null}

        <View style={[styles.card, styles.cardTop]}>
          <SettingRow
            icon="person-circle-outline"
            title={t('settings.account')}
            detail={maskEmail(email)}
            onPress={() => router.push('/account-security')}
          />
        </View>

        <View style={[styles.card, styles.cardGap]}>
          <SettingRow
            icon="shield-checkmark-outline"
            title={t('settings.permissions')}
            detail={summary}
            onPress={() => router.push('/permissions')}
          />
        </View>

        <SectionHeader title={t('settings.general')} />
        <View style={styles.card}>
          <SettingRow
            icon="language-outline"
            title={t('settings.language')}
            detail={languageLabel}
            onPress={() => setPickerOpen(true)}
          />
          <SettingRow
            icon="folder-open-outline"
            title={t('settings.cache')}
            detail={cacheSize === null ? '—' : formatBytes(cacheSize)}
            onPress={onClearCache}
          />
        </View>
        <Text style={styles.footnote}>{t('settings.languageNote')}</Text>

        <SectionHeader title={t('settings.privacy')} />
        <View style={styles.card}>
          <SettingRow icon="shield-outline" title={t('settings.privacyNotice')} onPress={() => Alert.alert(t('settings.privacyNotice'), t('settings.privacyBody'), [{ text: t('common.done') }])} />
          <SettingRow icon="settings-outline" title={t('settings.openSettings')} onPress={() => void Linking.openSettings()} />
        </View>
        <Text style={styles.footnote}>{t('settings.footer')}</Text>
      </Page>

      <Modal visible={pickerOpen} transparent animationType="fade" onRequestClose={() => setPickerOpen(false)}>
        <Pressable style={styles.backdrop} onPress={() => setPickerOpen(false)} accessibilityRole="button" accessibilityLabel={t('common.close')}>
          <View />
        </Pressable>
        <View style={styles.sheet}>
          <Text style={styles.sheetTitle}>{t('language.title')}</Text>
          {(['system', 'zh-Hans', 'zh-Hant', 'en'] as const).map((option) => {
            const active = preference === option;
            const label = option === 'system' ? t('language.system') : t(`language.${localeKey(option)}` as 'language.en');
            return (
              <Pressable
                key={option}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setPreference(option as LocalePreference);
                  setPickerOpen(false);
                }}
                style={({ pressed }) => [styles.option, pressed && { opacity: 0.7 }]}
              >
                <Text style={[styles.optionText, active && { color: colors.ink, fontWeight: '700' }]}>{label}</Text>
                {active ? <Ionicons name="checkmark" size={18} color={colors.success} /> : null}
              </Pressable>
            );
          })}
        </View>
      </Modal>
    </>
  );
}

function localeKey(value: LocalePreference) {
  return value === 'zh-Hans' ? 'zhHans' : value === 'zh-Hant' ? 'zhHant' : 'en';
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: 17, overflow: 'hidden' as const, marginBottom: 2 },
  cardTop: { marginTop: 4 },
  cardGap: { marginTop: 14, marginBottom: 6 },
  footnote: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 8, marginBottom: 20 },
  backdrop: { flex: 1, backgroundColor: 'rgba(14,23,18,0.35)' },
  sheet: { backgroundColor: colors.white, borderTopLeftRadius: 22, borderTopRightRadius: 22, paddingHorizontal: 20, paddingTop: 18, paddingBottom: 34 },
  sheetTitle: { color: colors.ink, fontSize: 17, fontWeight: '800' as const, marginBottom: 8 },
  option: { minHeight: 52, flexDirection: 'row' as const, alignItems: 'center' as const, justifyContent: 'space-between' },
  optionText: { color: colors.ink, fontSize: 15 },
  syncSummary: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, padding: 16, borderBottomWidth: 1, borderBottomColor: colors.line },
  syncTitle: { color: colors.ink, fontWeight: '800', fontSize: 15 },
  syncDetail: { color: colors.muted, fontSize: 12, lineHeight: 19, marginTop: 4 },
  cloudMessage: { color: colors.ink, backgroundColor: '#E9EDE5', borderRadius: 12, padding: 12, fontSize: 12, lineHeight: 19, marginBottom: 20 },
  conflictCard: { padding: 16, marginBottom: 10 },
  conflictActions: { flexDirection: 'row', gap: 8, marginTop: 13 },
  conflictButton: { flex: 1, borderColor: colors.line, borderWidth: 1, borderRadius: 10, paddingVertical: 11, alignItems: 'center' },
  conflictButtonText: { color: colors.ink, fontSize: 12, fontWeight: '700' },
});
