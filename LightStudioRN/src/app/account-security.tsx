import { Ionicons } from '@expo/vector-icons';
import { Stack, router } from 'expo-router';
import React from 'react';
import { Alert, KeyboardAvoidingView, Modal, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLocale } from '@/studio/i18n';
import { ConfirmDialog } from '@/studio/ConfirmDialog';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { HeaderBack, Page, SectionHeader, SettingRow } from '@/studio/ui';
import { useVerificationCodeCooldown } from '@/studio/use-verification-code-cooldown';

type Flow = 'password' | 'delete' | null;
type EmailStep = 'input' | 'code';

export default function AccountSecurityScreen() {
  const { t } = useLocale();
  const store = useStudio();
  const auth = store.cloudAuth;
  const session = store.cloudSession;
  const provider = store.cloudProvider;
  const sessionEmail = session?.state === 'signedIn' ? session.email ?? store.accountProfile?.email : store.accountProfile?.email;

  const [displayEmail, setDisplayEmail] = React.useState(sessionEmail ?? '');
  const [flow, setFlow] = React.useState<Flow>(null);
  const [code, setCode] = React.useState('');
  const [newPassword, setNewPassword] = React.useState('');
  const [confirmPassword, setConfirmPassword] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState('');
  const [codeSent, setCodeSent] = React.useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = React.useState(false);
  const [confirmSignOutOpen, setConfirmSignOutOpen] = React.useState(false);
  const codeCooldown = useVerificationCodeCooldown();

  const [emailOpen, setEmailOpen] = React.useState(false);
  const [emailStep, setEmailStep] = React.useState<EmailStep>('input');
  const [newEmail, setNewEmail] = React.useState('');
  const [emailCode, setEmailCode] = React.useState('');
  const [emailRemaining, setEmailRemaining] = React.useState<number | null>(null);
  const [emailBusy, setEmailBusy] = React.useState(false);

  const deletionDeadline = session?.state === 'signedIn' ? session.deleteAfter : undefined;
  const [daysLeft, setDaysLeft] = React.useState(0);

  const [backups, setBackups] = React.useState<{ backupId: string; createdAt: string }[] | null>(null);
  const [restoreOpen, setRestoreOpen] = React.useState(false);
  const [libraryBusy, setLibraryBusy] = React.useState(false);

  React.useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {
      if (!active || !deletionDeadline) return;
      const remaining = new Date(deletionDeadline).getTime() - Date.now();
      setDaysLeft(Math.max(0, Math.ceil(remaining / 86400000)));
    });
    return () => {
      active = false;
    };
  }, [deletionDeadline]);

  // 进入页面时读取邮箱与剩余更换次数，避免显示过期的本地值。
  React.useEffect(() => {
    let active = true;
    void Promise.resolve()
      .then(() => (provider === 'email' && auth && store.isOnline ? auth.emailChangeStatus() : null))
      .then((status) => {
        if (!active || !status) return;
        setEmailRemaining(status.remaining);
        if (status.email) setDisplayEmail(status.email);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [auth, provider, store.isOnline]);

  const run = async (action: () => Promise<string>) => {
    if (busy) return;
    if (!store.requireOnline(t('settings.account'))) return;
    setBusy(true);
    setMessage('');
    try {
      setMessage(await action());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('security.invalidCode'));
    } finally {
      setBusy(false);
    }
  };

  const openFlow = (next: Flow) => {
    setFlow(flow === next ? null : next);
    setCode('');
    setNewPassword('');
    setConfirmPassword('');
    setCodeSent(false);
    setMessage('');
  };

  const signOut = () => {
    setConfirmSignOutOpen(true);
  };

  const sendPasswordCode = () =>
    void run(async () => {
      if (codeCooldown.coolingDown) return '';
      if (!auth) throw new Error(t('security.unknownEmail'));
      if (!/^\S+@\S+\.\S+$/.test(displayEmail.trim())) throw new Error(t('security.unknownEmail'));
      await auth.requestPasswordReset(displayEmail.trim().toLowerCase());
      setCodeSent(true);
      codeCooldown.start();
      return t('security.passwordSent');
    });

  const submitNewPassword = () =>
    void run(async () => {
      if (!auth) throw new Error(t('security.unknownEmail'));
      if (!/^\d{6}$/.test(code)) throw new Error(t('security.invalidCode'));
      if (!/^(?=.*[A-Za-z])(?=.*\d).{8,128}$/.test(newPassword)) throw new Error(t('security.invalidPassword'));
      if (newPassword !== confirmPassword) throw new Error(t('security.mismatch'));
      await auth.resetPassword(displayEmail.trim().toLowerCase(), code, newPassword);
      await auth.signOut();
      router.replace('/auth');
      return '';
    });

  const sendDeletionCode = () =>
    void run(async () => {
      if (codeCooldown.coolingDown) return '';
      if (!auth) throw new Error(t('security.unknownEmail'));
      await auth.requestAccountDeletion();
      setCodeSent(true);
      codeCooldown.start();
      return t('security.passwordSent');
    });

  const confirmDeletion = () => {
    if (!/^\d{6}$/.test(code)) {
      setMessage(t('security.invalidCode'));
      return;
    }
    setConfirmDeleteOpen(true);
  };

  const backupLibrary = async () => {
    if (!store.requireOnline(t('security.backupLibrary'))) return;
    if (libraryBusy) return;
    setLibraryBusy(true);
    try {
      await store.uploadNow([]);
      Alert.alert(t('security.backupDone'));
    } catch (error) {
      Alert.alert(t('security.backupLibrary'), error instanceof Error ? error.message : t('security.unknownEmail'));
    } finally {
      setLibraryBusy(false);
    }
  };

  const openRestore = async () => {
    if (!store.requireOnline(t('security.restoreLibrary'))) return;
    const cloud = store.cloud;
    if (!cloud || libraryBusy) return;
    setLibraryBusy(true);
    try {
      const list = await cloud.client.listLibrary();
      setBackups(list);
      setRestoreOpen(true);
    } catch (error) {
      Alert.alert(t('security.restoreLibrary'), error instanceof Error ? error.message : t('security.unknownEmail'));
    } finally {
      setLibraryBusy(false);
    }
  };

  const restoreBackup = (backupId: string) => {
    if (!store.requireOnline(t('security.restoreLibrary'))) return;
    const local = store.localStore;
    const cloud = store.cloud;
    if (!local || !cloud || libraryBusy) return;
    setLibraryBusy(true);
    void cloud.client
      .readLibrary(backupId)
      .then((snapshot) => local.library.restore(backupId, snapshot))
      .then((result) => {
        setRestoreOpen(false);
        Alert.alert(result.alreadyImported ? t('security.restoreSkipped') : t('security.restoreDone', { n: result.imported }));
      })
      .catch((error) => {
        Alert.alert(t('security.restoreLibrary'), error instanceof Error ? error.message : t('security.unknownEmail'));
      })
      .finally(() => setLibraryBusy(false));
  };

  const restore = () =>
    void run(async () => {
      if (!auth) throw new Error(t('security.unknownEmail'));
      await auth.cancelAccountDeletion();
      await store.refreshAccountProfile().catch(() => {});
      return '';
    });

  const startEmailChange = () => {
    if (!store.requireOnline(t('security.changeEmail'))) return;
    Alert.alert(t('security.changeEmail'), t('security.changeEmailConfirm', { n: emailRemaining ?? 3 }), [
      { text: t('common.cancel'), style: 'cancel' },
      {
        text: t('security.goChange'),
        onPress: () => {
          setEmailStep('input');
          setNewEmail('');
          setEmailCode('');
          setMessage('');
          setEmailOpen(true);
        },
      },
    ]);
  };

  const sendEmailCode = async () => {
    if (!auth || emailBusy || codeCooldown.coolingDown) return;
    if (!store.requireOnline(t('security.changeEmail'))) return;
    if (!/^\S+@\S+\.\S+$/.test(newEmail.trim())) {
      setMessage(t('请输入有效的邮箱地址'));
      return;
    }
    setEmailBusy(true);
    setMessage('');
    try {
      const result = await auth.startEmailChange(newEmail.trim().toLowerCase());
      codeCooldown.start();
      setEmailRemaining(result.remaining);
      setEmailCode('');
      setEmailStep('code');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('security.invalidCode'));
    } finally {
      setEmailBusy(false);
    }
  };

  const confirmEmailChange = async () => {
    if (!auth || emailBusy) return;
    if (!store.requireOnline(t('security.changeEmail'))) return;
    if (!/^\d{6}$/.test(emailCode)) {
      setMessage(t('security.invalidCode'));
      return;
    }
    setEmailBusy(true);
    setMessage('');
    try {
      const result = await auth.confirmEmailChange(newEmail.trim().toLowerCase(), emailCode);
      setEmailRemaining(result.remaining);
      setDisplayEmail(result.email);
      setEmailOpen(false);
      setNewEmail('');
      setEmailCode('');
      await store.refreshAccountProfile().catch(() => {});
      Alert.alert(t('security.emailChanged'), t('security.emailUpdated', { email: result.email }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : t('security.invalidCode'));
    } finally {
      setEmailBusy(false);
    }
  };

  return (
    <>
      <Stack.Screen options={{ title: t('security.title'), headerLeft: () => <HeaderBack /> }} />
      <Page>
        {deletionDeadline ? (
          <View style={styles.banner}>
            <Text style={styles.bannerTitle}>{t('security.deleting')}</Text>
            <Text style={styles.bannerBody}>{t('security.deletingHint', { days: daysLeft })}</Text>
            <Pressable accessibilityRole="button" disabled={busy} onPress={restore} style={({ pressed }) => [styles.bannerButton, pressed && { opacity: 0.8 }]}>
              <Text style={styles.bannerButtonText}>{t('security.restore')}</Text>
            </Pressable>
          </View>
        ) : null}

        <SectionHeader title={t('security.identity')} />
        <View style={styles.card}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${t('security.email')}，${displayEmail}，${t('security.changeEmail')}`}
            onPress={() => (provider === 'email' ? startEmailChange() : undefined)}
            style={({ pressed }) => [styles.staticRow, pressed && provider === 'email' && { opacity: 0.7 }]}
          >
            <View style={styles.rowIcon}>
              <Ionicons name="mail-outline" size={19} color={colors.ink} />
            </View>
            <Text style={styles.staticTitle}>{t('security.email')}</Text>
            <Text numberOfLines={1} style={styles.emailValue}>{displayEmail || '—'}</Text>
            {provider === 'email' ? <Text style={styles.changeLabel}>{t('security.changeShort')}</Text> : null}
          </Pressable>
          <StaticRow
            icon="person-outline"
            title={t('security.accountType')}
            detail={provider === 'email' ? t('security.typeEmail') : provider === 'apple' ? 'Apple' : '—'}
          />
        </View>

        <SectionHeader title={t('security.methods')} />
        <View style={styles.card}>
          <StaticRow icon="key-outline" title={t('security.methodsValueEmail')} detail={t('security.current')} />
          <StaticRow icon="logo-google" title="Google" detail={t('security.methodsUnbound', { name: 'Google' })} />
        </View>
        <Text style={styles.footnote}>{t('security.devicesHint')}</Text>

        <View style={{ height: 18 }} />
        <SectionHeader title={t('security.library')} />
        <View style={styles.card}>
          <SettingRow icon="cloud-upload-outline" title={t('security.backupLibrary')} onPress={() => void backupLibrary()} />
          <SettingRow icon="cloud-download-outline" title={t('security.restoreLibrary')} onPress={() => void openRestore()} />
        </View>
        <Text style={styles.footnote}>{t('security.libraryHint')}</Text>

        <View style={{ height: 18 }} />
        <SectionHeader title={t('security.danger')} />
        <View style={styles.card}>
          {provider === 'email' ? <SettingRow icon="lock-closed-outline" title={t('security.password')} onPress={() => openFlow('password')} /> : null}
          {provider === 'email' ? <SettingRow icon="trash-outline" title={t('security.delete')} danger onPress={() => openFlow('delete')} /> : null}
          <SettingRow icon="log-out-outline" title={t('security.signOut')} danger onPress={signOut} />
        </View>

        {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}

        {flow === 'password' ? (
          <View style={styles.form}>
            <Text style={styles.formTitle}>{t('security.password')}</Text>
            <Text style={styles.formHint}>{t('security.passwordHint')}</Text>
            {codeSent ? (
              <TextInput
                accessibilityLabel={t('security.codePlaceholder')}
                placeholder={t('security.codePlaceholder')}
                placeholderTextColor={colors.muted}
                value={code}
                onChangeText={setCode}
                keyboardType="number-pad"
                maxLength={6}
                style={styles.input}
              />
            ) : null}
            <TextInput
              accessibilityLabel={t('security.newPassword')}
              placeholder={t('security.newPassword')}
              placeholderTextColor={colors.muted}
              value={newPassword}
              onChangeText={setNewPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <TextInput
              accessibilityLabel={t('security.confirmPassword')}
              placeholder={t('security.confirmPassword')}
              placeholderTextColor={colors.muted}
              value={confirmPassword}
              onChangeText={setConfirmPassword}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              style={styles.input}
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy || (!codeSent && codeCooldown.coolingDown)}
              onPress={codeSent ? submitNewPassword : sendPasswordCode}
              style={({ pressed }) => [styles.action, (pressed || busy || (!codeSent && codeCooldown.coolingDown)) && { opacity: 0.65 }]}
            >
              <Text style={styles.actionText}>{codeSent ? t('security.passwordConfirm') : codeCooldown.coolingDown ? t('security.resendIn', { n: codeCooldown.secondsLeft }) : t('security.passwordSend')}</Text>
            </Pressable>
            {codeSent ? <ResendButton t={t} busy={busy} cooldown={codeCooldown} onPress={sendPasswordCode} /> : null}
          </View>
        ) : null}

        {flow === 'delete' ? (
          <View style={styles.form}>
            <Text style={styles.formTitle}>{t('security.delete')}</Text>
            <Text style={styles.formHint}>{t('security.deleteHint')}</Text>
            {codeSent ? <TextInput
              accessibilityLabel={t('security.codePlaceholder')}
              placeholder={t('security.codePlaceholder')}
              placeholderTextColor={colors.muted}
              value={code}
              onChangeText={setCode}
              keyboardType="number-pad"
              maxLength={6}
              style={styles.input}
            /> : null}
            <Pressable
              accessibilityRole="button"
              disabled={busy || (!codeSent && codeCooldown.coolingDown)}
              onPress={codeSent ? confirmDeletion : sendDeletionCode}
              style={({ pressed }) => [styles.action, styles.dangerAction, (pressed || busy || (!codeSent && codeCooldown.coolingDown)) && { opacity: 0.65 }]}
            >
              <Text style={styles.actionText}>{codeSent ? t('security.deleteConfirm') : codeCooldown.coolingDown ? t('security.resendIn', { n: codeCooldown.secondsLeft }) : t('security.deleteSend')}</Text>
            </Pressable>
            {codeSent ? <ResendButton t={t} busy={busy} cooldown={codeCooldown} onPress={sendDeletionCode} /> : null}
          </View>
        ) : null}
      </Page>

      <ConfirmDialog visible={confirmDeleteOpen} title={t('security.delete')} description={t('security.deleteConfirmBody')} confirmLabel={t('security.deleteConfirm')} busy={busy} onCancel={() => setConfirmDeleteOpen(false)} onConfirm={() => {
        setConfirmDeleteOpen(false);
        void run(async () => {
          if (!auth) throw new Error(t('security.unknownEmail'));
          await auth.deleteAccount(code);
          router.replace('/auth');
          return '';
        });
      }} />
      <ConfirmDialog visible={confirmSignOutOpen} title={t('security.signOutTitle')} description={`${t('security.signOutBody')}${store.pendingProjectCount + (store.pendingLibrary ? 1 : 0) > 0 ? `\n\n${t('security.signOutPending', { n: store.pendingProjectCount + (store.pendingLibrary ? 1 : 0) })}` : ''}`} confirmLabel={t('security.signOut')} danger={false} busy={busy} onCancel={() => setConfirmSignOutOpen(false)} onConfirm={() => {
        setConfirmSignOutOpen(false);
        setBusy(true);
        void store.signOut()
          .then(() => router.replace('/auth'))
          .catch((error) => setMessage(error instanceof Error ? error.message : t('security.invalidCode')))
          .finally(() => setBusy(false));
      }} />

      <Modal visible={emailOpen} transparent animationType="fade" onRequestClose={() => setEmailOpen(false)}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={styles.modalRoot}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setEmailOpen(false)} accessibilityRole="button" accessibilityLabel={t('common.close')} />
          <View style={styles.dialog}>
          <View style={styles.sheetHeader}>
            <Text style={styles.sheetTitle}>{emailStep === 'input' ? t('security.emailInputTitle') : t('security.emailCodeTitle')}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={() => setEmailOpen(false)} hitSlop={10}>
              <Ionicons name="close" size={20} color={colors.muted} />
            </Pressable>
          </View>
          <Text style={styles.sheetHint}>
            {emailStep === 'input' ? t('security.changeEmailHint') : t('security.emailCodeHint', { email: newEmail.trim() })}
          </Text>
          {emailRemaining !== null ? <Text style={styles.sheetHint}>{t('security.emailRemaining', { n: emailRemaining })}</Text> : null}

          {emailStep === 'input' ? (
            <>
              <TextInput
                accessibilityLabel={t('security.newEmail')}
                placeholder={t('security.newEmail')}
                placeholderTextColor={colors.muted}
                value={newEmail}
                onChangeText={setNewEmail}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                textContentType="none"
                keyboardType="email-address"
                style={styles.input}
              />
              <Pressable
                accessibilityRole="button"
                disabled={emailBusy || codeCooldown.coolingDown}
                onPress={() => void sendEmailCode()}
                style={({ pressed }) => [styles.action, (pressed || emailBusy || codeCooldown.coolingDown) && { opacity: 0.65 }]}
              >
                <Text style={styles.actionText}>{codeCooldown.coolingDown ? t('security.resendIn', { n: codeCooldown.secondsLeft }) : t('security.emailSend')}</Text>
              </Pressable>
            </>
          ) : (
            <>
              <Pressable accessibilityRole="button" onPress={() => undefined} style={styles.codeRow}>
                {[0, 1, 2, 3, 4, 5].map((index) => (
                  <View key={index} style={[styles.codeBox, emailCode.length === index && styles.codeBoxActive]}>
                    <Text style={styles.codeDigit}>{emailCode[index] ?? ''}</Text>
                  </View>
                ))}
                <TextInput
                  accessibilityLabel={t('security.emailCodeTitle')}
                  value={emailCode}
                  onChangeText={(value) => setEmailCode(value.replace(/\D/g, '').slice(0, 6))}
                  keyboardType="number-pad"
                  autoComplete="off"
                  textContentType="none"
                  maxLength={6}
                  autoFocus
                  style={styles.codeInput}
                />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={emailBusy}
                onPress={() => void confirmEmailChange()}
                style={({ pressed }) => [styles.action, (pressed || emailBusy) && { opacity: 0.85 }]}
              >
                <Text style={styles.actionText}>{t('security.emailConfirm')}</Text>
              </Pressable>
              <Pressable accessibilityRole="button" disabled={emailBusy || codeCooldown.coolingDown} onPress={() => void sendEmailCode()} hitSlop={8} style={{ alignSelf: 'center', paddingVertical: 10, opacity: codeCooldown.coolingDown ? 0.65 : 1 }}>
                <Text style={styles.resend}>{codeCooldown.coolingDown ? t('security.resendIn', { n: codeCooldown.secondsLeft }) : t('security.resend')}</Text>
              </Pressable>
            </>
          )}
            {message ? <Text accessibilityRole="alert" style={styles.message}>{message}</Text> : null}
          </View>
        </KeyboardAvoidingView>
      </Modal>

      <Modal visible={restoreOpen} transparent animationType="fade" onRequestClose={() => setRestoreOpen(false)}>
        <View style={styles.modalRoot}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setRestoreOpen(false)} accessibilityRole="button" accessibilityLabel={t('common.close')} />
          <View style={styles.dialog}>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>{t('security.restoreLibrary')}</Text>
              <Pressable accessibilityRole="button" accessibilityLabel={t('common.close')} onPress={() => setRestoreOpen(false)} hitSlop={10}>
                <Ionicons name="close" size={20} color={colors.muted} />
              </Pressable>
            </View>
            <Text style={styles.sheetHint}>{t('security.restoreHint')}</Text>
            {backups && backups.length ? (
              backups.map((item) => (
                <Pressable
                  key={item.backupId}
                  accessibilityRole="button"
                  disabled={libraryBusy}
                  onPress={() => restoreBackup(item.backupId)}
                  style={({ pressed }) => [styles.backupRow, pressed && { opacity: 0.7 }]}
                >
                  <Text style={styles.backupTime}>{new Date(item.createdAt).toLocaleString()}</Text>
                  <Ionicons name="download-outline" size={18} color={colors.muted} />
                </Pressable>
              ))
            ) : (
              <Text style={styles.sheetHint}>{t('security.noBackups')}</Text>
            )}
          </View>
        </View>
      </Modal>
    </>
  );
}

function StaticRow({ icon, title, detail }: { icon: React.ComponentProps<typeof Ionicons>['name']; title: string; detail: string }) {
  return (
    <View style={styles.staticRow}>
      <View style={styles.rowIcon}>
        <Ionicons name={icon} size={19} color={colors.ink} />
      </View>
      <Text style={styles.staticTitle}>{title}</Text>
      <Text numberOfLines={1} style={styles.staticDetail}>{detail}</Text>
    </View>
  );
}

function ResendButton({ t, busy, cooldown, onPress }: {
  t: (key: string, values?: Record<string, string | number>) => string;
  busy: boolean;
  cooldown: ReturnType<typeof useVerificationCodeCooldown>;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" disabled={busy || cooldown.coolingDown} onPress={onPress} hitSlop={8} style={{ alignSelf: 'center', paddingVertical: 10, opacity: cooldown.coolingDown ? 0.65 : 1 }}>
      <Text style={styles.resend}>{cooldown.coolingDown ? t('security.resendIn', { n: cooldown.secondsLeft }) : t('security.resend')}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { backgroundColor: colors.white, borderRadius: 17, overflow: 'hidden', marginBottom: 2 },
  staticRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 15, paddingVertical: 14 },
  rowIcon: { width: 34, height: 34, borderRadius: 11, backgroundColor: '#F2F3EE', alignItems: 'center', justifyContent: 'center' },
  staticTitle: { color: colors.ink, fontSize: 14, fontWeight: '600', flex: 1 },
  staticDetail: { color: colors.muted, fontSize: 12, maxWidth: 170, textAlign: 'right' },
  emailValue: { color: colors.muted, fontSize: 12, maxWidth: 160, textAlign: 'right' },
  changeLabel: { color: colors.success, fontSize: 12, fontWeight: '700' },
  banner: { backgroundColor: '#F9EBD3', borderRadius: 16, padding: 16, gap: 6, marginBottom: 18 },
  bannerTitle: { color: '#755B34', fontSize: 15, fontWeight: '800' },
  bannerBody: { color: '#755B34', fontSize: 12, lineHeight: 18 },
  bannerButton: { alignSelf: 'flex-start', backgroundColor: '#755B34', borderRadius: 10, paddingHorizontal: 14, paddingVertical: 8, marginTop: 6 },
  bannerButtonText: { color: colors.white, fontSize: 12, fontWeight: '700' },
  footnote: { color: colors.muted, fontSize: 11, lineHeight: 17, marginTop: 8 },
  message: { color: colors.muted, fontSize: 12, lineHeight: 18, marginTop: 12 },
  form: { backgroundColor: colors.white, borderRadius: 17, padding: 16, gap: 10, marginTop: 16 },
  formTitle: { color: colors.ink, fontSize: 15, fontWeight: '700' },
  formHint: { color: colors.muted, fontSize: 12, lineHeight: 19 },
  input: { minHeight: 45, borderRadius: 11, backgroundColor: colors.paper, paddingHorizontal: 12, fontSize: 13, color: colors.ink },
  action: { minHeight: 48, borderRadius: 13, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' },
  dangerAction: { backgroundColor: colors.danger },
  actionText: { color: colors.white, fontSize: 14, fontWeight: '700' },
  modalRoot: { flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 24, backgroundColor: 'rgba(14,23,18,0.35)' },
  dialog: { width: '100%', zIndex: 1, backgroundColor: colors.white, borderRadius: 22, paddingHorizontal: 20, paddingVertical: 20, gap: 10 },
  sheetHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  sheetTitle: { color: colors.ink, fontSize: 17, fontWeight: '800' },
  sheetHint: { color: colors.muted, fontSize: 12, lineHeight: 18 },
  codeRow: { flexDirection: 'row', justifyContent: 'space-between', gap: 8, position: 'relative', marginTop: 4 },
  codeBox: { flex: 1, height: 54, borderRadius: 12, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.paper, alignItems: 'center', justifyContent: 'center' },
  codeBoxActive: { borderColor: colors.success, backgroundColor: colors.white },
  codeDigit: { color: colors.ink, fontSize: 22, fontWeight: '700' },
  codeInput: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0.02, color: 'transparent' },
  resend: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  backupRow: { minHeight: 46, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', borderTopWidth: 1, borderTopColor: colors.line },
  backupTime: { color: colors.ink, fontSize: 13 },
});
