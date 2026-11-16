import Constants from 'expo-constants';
import * as Apple from 'expo-apple-authentication';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { googleSignIn } from '@/studio/google-auth';
import { authErrorMessage, previewEmailAuth } from '@/studio/auth-contract';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';

export default function AuthScreen() {
  const insets = useSafeAreaInsets();
  const store = useStudio();
  const params = useLocalSearchParams<{ mode?: string; returnTo?: string; templateId?: string; projectId?: string }>();
  const mode = params.mode === 'register' ? 'register' : 'login';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitBusy, setSubmitBusy] = useState(false);
  const [appleBusy, setAppleBusy] = useState(false);
  const [appleAvailable, setAppleAvailable] = useState(false);
  useEffect(() => { if (Constants.expoConfig?.ios?.usesAppleSignIn === false) return; Apple.isAvailableAsync().then(setAppleAvailable).catch(() => {}); }, []);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [enterAfterAuth, setEnterAfterAuth] = useState(false);
  const canClose = store.accessMode !== 'signedOut';
  const signedIn = store.accessMode === 'apple' || store.accessMode === 'demo' || store.accessMode === 'google';

  useEffect(() => {
    if (!enterAfterAuth || !canClose) return;
    if (store.accessMode === 'apple') { router.dismissTo('/(tabs)'); return; }
    if (params.projectId) router.dismissTo({ pathname: '/editor/[id]', params: { id: params.projectId } });
    else if (params.templateId) router.dismissTo({ pathname: '/template/[id]', params: { id: params.templateId } });
    else if (params.returnTo === 'projects') router.dismissTo('/projects');
    else if (params.returnTo === 'plans' || params.returnTo === 'favorites') router.dismissTo({ pathname: '/(tabs)/library', params: { section: params.returnTo } });
    else router.dismissTo('/(tabs)');
  }, [enterAfterAuth, canClose, store.accessMode, params.returnTo, params.projectId, params.templateId]);

  async function submit() {
    if (submitBusy) return;
    if (mode === 'register' && !name.trim()) { setError('请输入昵称'); return; }
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setError('请输入有效的邮箱地址'); return; }
    if (password.length < 8) { setError('密码至少需要 8 位'); return; }
    if (mode === 'register' && password !== confirmPassword) { setError('两次输入的密码不一致'); return; }
    setError('');
    setSubmitBusy(true);
    try {
      const displayName = mode === 'register'
        ? await previewEmailAuth.register({ displayName: name, email: email.trim().toLowerCase(), password })
        : await previewEmailAuth.signIn({ email: email.trim().toLowerCase(), password });
      setPassword('');
      setConfirmPassword('');
      store.demoSignIn(displayName);
      Alert.alert('已进入体验模式', '当前只演示前端登录状态；信息不会发送到服务器，应用也不会存储你输入的密码。', [{ text: '好的', onPress: () => setEnterAfterAuth(true) }]);
    } catch (cause) {
      setError(authErrorMessage(cause));
    } finally {
      setSubmitBusy(false);
    }
  }

  async function signInWithApple() {
    if (appleBusy) return;
    setAppleBusy(true); setError('');
    try { await store.signInWithApple(); setEnterAfterAuth(true); }
    catch (cause) {
      if ((cause as { code?: string })?.code !== 'ERR_REQUEST_CANCELED')
        setError(cause instanceof Error ? cause.message : 'Apple 登录失败。');
    } finally { setAppleBusy(false); }
  }

  async function signInWithGoogle() {
    if (googleBusy) return;
    setGoogleBusy(true);
    try {
      const account = await googleSignIn();
      if (account) {
        store.setGoogleUser(account);
        setEnterAfterAuth(true);
      }
    } catch (cause) {
      Alert.alert('无法使用 Google 登录', cause instanceof Error ? cause.message : '请稍后重试。');
    } finally {
      setGoogleBusy(false);
    }
  }

  function enterAsGuest() {
    store.continueAsGuest();
    setEnterAfterAuth(true);
  }

  function confirmSignOut() {
    Alert.alert('退出当前账号？', '退出后需要重新登录；本机体验数据会保留在这台设备上。', [
      { text: '取消', style: 'cancel' },
      { text: '退出登录', style: 'destructive', onPress: async () => {
        try { await store.signOut(); }
        catch { Alert.alert('退出失败', '请稍后重试。'); }
      } },
    ]);
  }

  if (signedIn) return <View style={{ flex: 1, backgroundColor: colors.paper }}>
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 18, paddingBottom: insets.bottom + 28 }}>
      <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel="返回个人页" style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center', marginBottom: 28 }}><Ionicons name="arrow-back" size={23} color={colors.ink} /></Pressable>
      <Text style={{ color: colors.ink, fontSize: 30, fontWeight: '800' }}>账号状态</Text>
      <Text style={{ color: colors.muted, fontSize: 13, marginTop: 6, marginBottom: 23 }}>管理当前使用的账号</Text>
      <View style={{ backgroundColor: colors.white, borderRadius: 20, padding: 22, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="person" size={26} color={colors.gold} /></View>
        <View style={{ flex: 1 }}><Text style={{ color: colors.ink, fontSize: 17, fontWeight: '700' }}>{store.appleUser ? (store.appleUser.user.displayName ?? 'Apple 用户') : store.googleUser?.name ?? store.demoUser}</Text><Text style={{ color: colors.muted, fontSize: 12, marginTop: 5 }}>{store.appleUser ? 'Apple 账号 · 服务端已验证' : store.googleUser?.email ?? '本机体验账号'}</Text></View>
      </View>
      <View style={{ backgroundColor: '#F9EBD3', borderRadius: 14, padding: 16, marginTop: 18 }}><Text style={{ color: '#755B34', fontSize: 12, lineHeight: 20 }}>{store.appleUser ? 'Apple 登录已连接后端。项目已接入本机 SQLite，按账号隔离；主页面新建项目默认为本机保存。游客和体验数据不会自动导入。' : '项目、收藏与方案目前保存在本机。邮箱表单只演示登录流程；账号验证和云端同步将在接入服务后启用。'}</Text></View>
      <Pressable onPress={confirmSignOut} accessibilityRole="button" style={{ height: 50, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', marginTop: 25 }}><Text style={{ color: colors.danger, fontSize: 14, fontWeight: '700' }}>退出登录</Text></Pressable>
    </ScrollView>
  </View>;

  return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.editor }}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ minHeight: '100%', paddingBottom: insets.bottom + 32 }}>
      <LinearGradient colors={['#14231C', '#283F30', colors.editor]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ paddingTop: insets.top + 12, paddingHorizontal: 25, height: 310, overflow: 'hidden' }}>
        <View style={{ position: 'absolute', width: 290, height: 290, borderRadius: 145, backgroundColor: 'rgba(242,188,102,0.11)', right: -80, top: -122 }} />
        {canClose ? <Pressable onPress={() => router.back()} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.11)' }} accessibilityRole="button" accessibilityLabel="关闭登录页"><Ionicons name="close" size={21} color={colors.white} /></Pressable> : <View style={{ height: 36 }} />}
        <View style={{ marginTop: 30, width: 64, height: 64, borderRadius: 20, backgroundColor: colors.gold, justifyContent: 'center', alignItems: 'center', transform: [{ rotate: '-8deg' }] }}><Ionicons name="sunny" size={35} color={colors.ink} /></View>
        <Text style={{ color: colors.white, fontSize: 29, fontWeight: '800', marginTop: 20, letterSpacing: 0.4 }}>让灵感，持续发光。</Text>
        <Text style={{ color: '#C8D6C8', fontSize: 13, marginTop: 8, lineHeight: 19 }}>保存喜欢的布光方案，随时回到创作现场。</Text>
      </LinearGradient>
      <View style={{ marginHorizontal: 17, marginTop: -12, backgroundColor: colors.paper, borderRadius: 28, padding: 24, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } }}>
        <View style={{ flexDirection: 'row', gap: 20, borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: 13, marginBottom: 23 }}>
          {(['login', 'register'] as const).map((item) => <Pressable key={item} onPress={() => { router.setParams({ mode: item }); setError(''); }} accessibilityRole="tab" accessibilityState={{ selected: mode === item }} style={{ paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: mode === item ? colors.ink : 'transparent' }}><Text style={{ color: mode === item ? colors.ink : colors.muted, fontSize: 17, fontWeight: '700' }}>{item === 'login' ? '登录' : '注册'}</Text></Pressable>)}
        </View>
        <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>{mode === 'login' ? '欢迎回来' : '创建你的账号'}</Text>
        <Text style={{ color: colors.muted, fontSize: 12, marginTop: 5, marginBottom: 22 }}>{mode === 'login' ? '继续完成你的下一次布光。' : '从第一套方案开始，记录你的创作。'}</Text>
        {mode === 'register' ? <Field label="昵称" icon="person-outline" placeholder="怎么称呼你" value={name} onChange={setName} /> : null}
        <Field label="邮箱" icon="mail-outline" placeholder="your@email.com" value={email} onChange={setEmail} keyboardType="email-address" />
        <Field label="密码" icon="lock-closed-outline" placeholder="至少 8 位" value={password} onChange={setPassword} secure={!showPassword} accessory={<Pressable onPress={() => setShowPassword(!showPassword)} accessibilityLabel={showPassword ? '隐藏密码' : '显示密码'}><Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={19} color={colors.muted} /></Pressable>} />
        {mode === 'register' ? <Field label="确认密码" icon="lock-closed-outline" placeholder="再次输入密码" value={confirmPassword} onChange={setConfirmPassword} secure={!showPassword} /> : null}
        {store.appleError ? <Text style={{ color: colors.danger, marginBottom: 12 }}>{store.appleError}</Text> : null}
        {error ? <Text style={{ color: colors.danger, fontSize: 12, marginTop: -3, marginBottom: 12 }}>{error}</Text> : null}
        <Pressable onPress={submit} disabled={submitBusy || appleBusy} accessibilityRole="button" style={({ pressed }) => ({ backgroundColor: colors.ink, borderRadius: 15, height: 52, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9, marginTop: 7, opacity: pressed || submitBusy ? 0.82 : 1 })}>
          {submitBusy ? <ActivityIndicator color={colors.gold} /> : <><Text style={{ color: colors.white, fontSize: 15, fontWeight: '700' }}>{mode === 'login' ? '登录并继续' : '注册并进入'}</Text><Ionicons name="arrow-forward" size={18} color={colors.gold} /></>}
        </Pressable>
        <Pressable disabled={appleBusy} onPress={() => { store.continueLocally(); setEnterAfterAuth(true); }} style={{alignItems:'center',paddingVertical:16}}><Text>本机联调（无需登录，可保存项目）</Text></Pressable>
        <Pressable disabled={appleBusy} onPress={enterAsGuest} style={{ alignItems: 'center', paddingTop: 16, paddingBottom: 1 }} accessibilityRole="button" accessibilityLabel="游客登录"><Text style={{ color: colors.muted, fontSize: 12, fontWeight: '600' }}>游客登录</Text></Pressable>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 18 }}><View style={{ flex: 1, height: 1, backgroundColor: colors.line }} /><Text style={{ color: colors.muted, fontSize: 11 }}>或使用其他方式</Text><View style={{ flex: 1, height: 1, backgroundColor: colors.line }} /></View>
        {appleAvailable ? <View pointerEvents={appleBusy || googleBusy || submitBusy ? 'none' : 'auto'} style={{ marginBottom: 12, opacity: appleBusy ? 0.5 : 1 }}>
          <Apple.AppleAuthenticationButton buttonType={Apple.AppleAuthenticationButtonType.SIGN_IN} buttonStyle={Apple.AppleAuthenticationButtonStyle.BLACK} cornerRadius={15} style={{ width: '100%', height: 52 }} onPress={signInWithApple} />
        </View> : null}
        {appleBusy ? <ActivityIndicator style={{ marginBottom: 10 }} /> : null}
        <Pressable onPress={signInWithGoogle} disabled={googleBusy || appleBusy} accessibilityRole="button" accessibilityLabel="使用 Google 账号登录" style={({ pressed }) => ({ height: 52, borderRadius: 15, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, opacity: pressed || googleBusy ? 0.65 : 1 })}>
          {googleBusy ? <ActivityIndicator color={colors.ink} /> : <><Ionicons name="logo-google" size={19} color="#4285F4" /><Text style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>使用 Google 登录</Text></>}
        </Pressable>
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}

function Field({ label, icon, placeholder, value, onChange, keyboardType, secure, accessory }: { label: string; icon: React.ComponentProps<typeof Ionicons>['name']; placeholder: string; value: string; onChange: (value: string) => void; keyboardType?: 'email-address'; secure?: boolean; accessory?: React.ReactNode }) {
  return <View style={{ marginBottom: 16 }}><Text style={{ color: colors.ink, fontSize: 12, fontWeight: '700', marginBottom: 8 }}>{label}</Text><View style={{ height: 52, borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10 }}><Ionicons name={icon} size={19} color={colors.muted} /><TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor="#A3AFA6" secureTextEntry={secure} keyboardType={keyboardType} autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" style={{ flex: 1, height: '100%', color: colors.ink, fontSize: 14 }} />{accessory}</View></View>;
}
