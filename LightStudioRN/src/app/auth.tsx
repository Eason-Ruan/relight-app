import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useLocalSearchParams } from 'expo-router';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Alert, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { useLocale } from '@/studio/i18n';
import { useVerificationCodeCooldown } from '@/studio/use-verification-code-cooldown';

export default function AuthScreen() {
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const store = useStudio();
  const params = useLocalSearchParams<{ mode?: string; returnTo?: string; templateId?: string; projectId?: string }>();
  const mode = params.mode === 'register' ? 'register' : 'login';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [code, setCode] = useState('');
  const [phase, setPhase] = useState<'form'|'registerCode'|'registerPassword'|'loginCode'|'forgot'|'reset'>('form');
  const [loginMethod, setLoginMethod] = useState<'password'|'code'>('password');
  const [registrationToken, setRegistrationToken] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [submitBusy, setSubmitBusy] = useState(false);
  const codeCooldown = useVerificationCodeCooldown();
  const [enterAfterAuth, setEnterAfterAuth] = useState(false);
  const canClose = store.accessMode !== 'signedOut';
  const signedIn = store.accessMode === 'email';

  useEffect(() => {
    if (!enterAfterAuth || !canClose) return;
    if (store.accessMode === 'email') { router.dismissTo('/(tabs)'); return; }
    if (params.projectId) router.dismissTo({ pathname: '/editor/[id]', params: { id: params.projectId } });
    else if (params.templateId) router.dismissTo({ pathname: '/template/[id]', params: { id: params.templateId } });
    else if (params.returnTo === 'projects') router.dismissTo('/projects');
    else if (params.returnTo === 'plans' || params.returnTo === 'favorites') router.dismissTo({ pathname: '/(tabs)/library', params: { section: params.returnTo } });
    else router.dismissTo('/(tabs)');
  }, [enterAfterAuth, canClose, store.accessMode, params.returnTo, params.projectId, params.templateId]);

  async function submit() {
    if (submitBusy) return;
    if (!store.cloudAuth) { setError(store.appleError ?? t("请先配置后端地址 EXPO_PUBLIC_API_URL，并重启开发服务。")); return; }
    if (!/^\S+@\S+\.\S+$/.test(email.trim())) { setError(t("请输入有效的邮箱地址")); return; }
    if (phase === 'registerPassword' && !name.trim()) { setError(t("请输入昵称")); return; }
    if ((phase === 'registerPassword' || phase === 'reset' || (phase === 'form' && mode === 'login' && loginMethod === 'password')) && !/^(?=.*[A-Za-z])(?=.*\d).{8,128}$/.test(password)) { setError(t("密码需要 8–128 位，并同时包含字母和数字")); return; }
    if (phase === 'registerPassword' && password !== confirmPassword) { setError(t("两次输入的密码不一致")); return; }
    if ((phase === 'registerCode' || phase === 'loginCode' || phase === 'reset') && !/^\d{6}$/.test(code)) { setError(t("请输入邮件中的 6 位验证码")); return; }
    setError('');
    setSubmitBusy(true);
    try {
      const address=email.trim().toLowerCase();
      if (phase === 'forgot') { await store.cloudAuth.requestPasswordReset(address); codeCooldown.start(); setPhase('reset'); setCode(''); }
      else if (phase === 'reset') {
        await store.cloudAuth.resetPassword(address,code,password);
        setPassword('');setCode('');setPhase('form');router.setParams({mode:'login'});
        Alert.alert(t("密码已重设"),t("请使用新密码登录。"));
      }
      else if (phase === 'registerCode') {
        const verified=await store.cloudAuth.verifyEmailRegistration(address,code);
        setRegistrationToken(verified.registrationToken);setCode('');setPhase('registerPassword');
      } else if (phase === 'registerPassword') {
        await store.cloudAuth.completeEmailRegistration(address,registrationToken,name.trim(),password);
        setRegistrationToken('');setPassword('');setConfirmPassword('');setEnterAfterAuth(true);
      } else if (phase === 'loginCode') {
        await store.cloudAuth.signInEmailWithCode(address,code);
        setCode('');setEnterAfterAuth(true);
      } else if (mode === 'register') {
        await store.cloudAuth.startEmailRegistration(address);
        codeCooldown.start();
        setCode('');setPhase('registerCode');
      } else if (loginMethod === 'code') {
        await store.cloudAuth.requestEmailLoginCode(address);
        codeCooldown.start();
        setCode('');setPhase('loginCode');
      } else {
        await store.cloudAuth.signInEmail(address,password);
        setPassword('');setEnterAfterAuth(true);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("操作失败，请稍后重试。"));
    } finally {
      setSubmitBusy(false);
    }
  }

  async function resend() {
    if (!store.cloudAuth || submitBusy || codeCooldown.coolingDown) return;
    setSubmitBusy(true);setError('');
    try {
      if (phase === 'registerCode') await store.cloudAuth.resendEmail(email.trim().toLowerCase());
      else if (phase === 'loginCode') await store.cloudAuth.requestEmailLoginCode(email.trim().toLowerCase());
      else await store.cloudAuth.requestPasswordReset(email.trim().toLowerCase());
      codeCooldown.start();
      Alert.alert(t("请求已提交"),phase === 'registerCode' ? t("请检查邮箱和垃圾邮件文件夹。") : t("如果该邮箱已注册，请检查收件箱和垃圾邮件文件夹。"));
    }
    catch (cause) { setError(cause instanceof Error ? cause.message : t("发送失败，请稍后重试。")); }
    finally { setSubmitBusy(false); }
  }

  function signInWithGoogle() {
    Alert.alert(t('无法使用 Google 登录'), t('Google 登录尚未接入后端账号，请先使用邮箱登录。'));
  }

  function confirmSignOut() {
    Alert.alert(t("退出当前账号？"), t("退出后需要重新登录；已保存的数据不会被删除。"), [
      { text: t("取消"), style: 'cancel' },
      { text: t("退出登录"), style: 'destructive', onPress: async () => {
        try { await store.signOut(); }
        catch { Alert.alert(t("退出失败"), t("请稍后重试。")); }
      } },
    ]);
  }

  if (signedIn) return <View style={{ flex: 1, backgroundColor: colors.paper }}>
    <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingTop: insets.top + 18, paddingBottom: insets.bottom + 28 }}>
      <Pressable onPress={() => router.back()} accessibilityRole="button" accessibilityLabel={t("\u8fd4\u56de\u4e2a\u4eba\u9875")} style={{ width: 38, height: 38, alignItems: 'center', justifyContent: 'center', marginBottom: 28 }}><Ionicons name="arrow-back" size={23} color={colors.ink} /></Pressable>
      <Text style={{ color: colors.ink, fontSize: 30, fontWeight: '800' }}>{t("\u8d26\u53f7\u72b6\u6001")}</Text>
      <Text style={{ color: colors.muted, fontSize: 13, marginTop: 6, marginBottom: 23 }}>{t("\u7ba1\u7406\u5f53\u524d\u4f7f\u7528\u7684\u8d26\u53f7")}</Text>
      <View style={{ backgroundColor: colors.white, borderRadius: 20, padding: 22, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
        <View style={{ width: 52, height: 52, borderRadius: 26, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="person" size={26} color={colors.gold} /></View>
        <View style={{ flex: 1 }}><Text style={{ color: colors.ink, fontSize: 17, fontWeight: '700' }}>{store.accountProfile?.displayName ?? store.appleUser?.user.displayName ?? t("用户")}</Text><Text style={{ color: colors.muted, fontSize: 12, marginTop: 5 }}>{t("邮箱账号 · 服务端已验证")}</Text></View>
      </View>
      <View style={{ backgroundColor: '#F9EBD3', borderRadius: 14, padding: 16, marginTop: 18 }}><Text style={{ color: '#755B34', fontSize: 12, lineHeight: 20 }}>{t("项目和方案先保存在本机，联网后可在设置中手动上传。")}</Text></View>
      <Pressable onPress={confirmSignOut} accessibilityRole="button" style={{ height: 50, borderRadius: 14, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', marginTop: 25 }}><Text style={{ color: colors.danger, fontSize: 14, fontWeight: '700' }}>{t("\u9000\u51fa\u767b\u5f55")}</Text></Pressable>
    </ScrollView>
  </View>;

  return <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: colors.editor }}>
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ minHeight: '100%', paddingBottom: insets.bottom + 32 }}>
      <LinearGradient colors={['#14231C', '#283F30', colors.editor]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ paddingTop: insets.top + 12, paddingHorizontal: 25, height: 310, overflow: 'hidden' }}>
        <View style={{ position: 'absolute', width: 290, height: 290, borderRadius: 145, backgroundColor: 'rgba(242,188,102,0.11)', right: -80, top: -122 }} />
        {canClose ? <Pressable onPress={() => router.back()} style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center', borderRadius: 18, backgroundColor: 'rgba(255,255,255,0.11)' }} accessibilityRole="button" accessibilityLabel={t("\u5173\u95ed\u767b\u5f55\u9875")}><Ionicons name="close" size={21} color={colors.white} /></Pressable> : <View style={{ height: 36 }} />}
        <View style={{ marginTop: 30, width: 64, height: 64, borderRadius: 20, backgroundColor: colors.gold, justifyContent: 'center', alignItems: 'center', transform: [{ rotate: '-8deg' }] }}><Ionicons name="sunny" size={35} color={colors.ink} /></View>
        <Text style={{ color: colors.white, fontSize: 29, fontWeight: '800', marginTop: 20, letterSpacing: 0.4 }}>{t("\u8ba9\u7075\u611f\uff0c\u6301\u7eed\u53d1\u5149\u3002")}</Text>
        <Text style={{ color: '#C8D6C8', fontSize: 13, marginTop: 8, lineHeight: 19 }}>{t("\u4fdd\u5b58\u559c\u6b22\u7684\u5e03\u5149\u65b9\u6848\uff0c\u968f\u65f6\u56de\u5230\u521b\u4f5c\u73b0\u573a\u3002")}</Text>
      </LinearGradient>
      <View style={{ marginHorizontal: 17, marginTop: -12, backgroundColor: colors.paper, borderRadius: 28, padding: 24, shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 18, shadowOffset: { width: 0, height: 8 } }}>
        <View style={{ flexDirection: 'row', gap: 20, borderBottomWidth: 1, borderBottomColor: colors.line, paddingBottom: 13, marginBottom: 23 }}>
          {(['login', 'register'] as const).map((item) => <Pressable key={item} onPress={() => { router.setParams({ mode: item }); setPhase('form');setRegistrationToken('');setCode('');setError(''); }} accessibilityRole="tab" accessibilityState={{ selected: mode === item }} style={{ paddingBottom: 4, borderBottomWidth: 2, borderBottomColor: mode === item ? colors.ink : 'transparent' }}><Text style={{ color: mode === item ? colors.ink : colors.muted, fontSize: 17, fontWeight: '700' }}>{item === 'login' ? t("登录") : t("注册")}</Text></Pressable>)}
        </View>
        <Text style={{ color: colors.ink, fontSize: 22, fontWeight: '800' }}>{phase === 'registerCode' ? t("验证你的邮箱") : phase === 'registerPassword' ? t("设置账号密码") : phase === 'loginCode' ? t("验证码登录") : phase === 'forgot' ? t("找回密码") : phase === 'reset' ? t("设置新密码") : mode === 'login' ? t("欢迎回来") : t("创建你的账号")}</Text>
        <Text style={{ color: colors.muted, fontSize: 12, marginTop: 5, marginBottom: 22 }}>{phase === 'registerCode' ? t('验证码已发送至 {email}', { email }) : phase === 'loginCode' ? t('如果 {email} 已注册，请查收验证码。', { email }) : phase === 'registerPassword' ? t('已验证 {email}，再设置昵称和密码。', { email }) : phase === 'reset' ? t("输入邮件中的验证码和新密码。") : phase === 'forgot' ? t("输入注册邮箱，获取重置验证码。") : mode === 'login' ? t("继续完成你的下一次布光。") : t("先验证邮箱，再设置密码。")}</Text>
        {phase === 'form' && mode === 'login' ? <View style={{ flexDirection: 'row', backgroundColor: '#E8ECE6', borderRadius: 12, padding: 4, marginBottom: 20 }}>
          {(['password','code'] as const).map((method) => <Pressable key={method} onPress={() => {setLoginMethod(method);setError('');}} accessibilityRole="tab" accessibilityState={{selected:loginMethod===method}} style={{flex:1,backgroundColor:loginMethod===method?colors.white:'transparent',borderRadius:9,paddingVertical:10,alignItems:'center'}}><Text style={{color:loginMethod===method?colors.ink:colors.muted,fontWeight:'700',fontSize:13}}>{method==='password'?t("密码登录"):t("验证码登录")}</Text></Pressable>)}
        </View> : null}
        {phase === 'registerPassword' ? <Field label={t("\u6635\u79f0")} icon="person-outline" placeholder={t("\u600e\u4e48\u79f0\u547c\u4f60")} value={name} onChange={setName} /> : null}
        {phase === 'form' || phase === 'forgot' ? <Field label={t("\u90ae\u7bb1")} icon="mail-outline" placeholder="your@email.com" value={email} onChange={setEmail} keyboardType="email-address" /> : null}
        {phase === 'registerCode' || phase === 'loginCode' || phase === 'reset' ? <Field label={t("\u9a8c\u8bc1\u7801")} icon="key-outline" placeholder={t("6 \u4f4d\u6570\u5b57\u9a8c\u8bc1\u7801")} value={code} onChange={setCode} keyboardType="number-pad" /> : null}
        {phase === 'registerPassword' || phase === 'reset' || (phase === 'form' && mode === 'login' && loginMethod === 'password') ? <Field label={phase === 'reset' ? t("新密码") : t("密码")} icon="lock-closed-outline" placeholder={t("\u81f3\u5c11 8 \u4f4d\uff0c\u542b\u5b57\u6bcd\u548c\u6570\u5b57")} value={password} onChange={setPassword} secure={!showPassword} accessory={<Pressable onPress={() => setShowPassword(!showPassword)} accessibilityLabel={showPassword ? t("隐藏密码") : t("显示密码")}><Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={19} color={colors.muted} /></Pressable>} /> : null}
        {phase === 'registerPassword' ? <Field label={t("\u786e\u8ba4\u5bc6\u7801")} icon="lock-closed-outline" placeholder={t("\u518d\u6b21\u8f93\u5165\u5bc6\u7801")} value={confirmPassword} onChange={setConfirmPassword} secure={!showPassword} /> : null}
        {error ? <Text style={{ color: colors.danger, fontSize: 12, marginTop: -3, marginBottom: 12 }}>{error}</Text> : null}
        <Pressable onPress={submit} disabled={submitBusy} accessibilityRole="button" style={({ pressed }) => ({ backgroundColor: colors.ink, borderRadius: 15, height: 52, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9, marginTop: 7, opacity: pressed || submitBusy ? 0.82 : 1 })}>
          {submitBusy ? <ActivityIndicator color={colors.gold} /> : <><Text style={{ color: colors.white, fontSize: 15, fontWeight: '700' }}>{phase === 'registerCode' ? t("验证邮箱") : phase === 'registerPassword' ? t("完成注册") : phase === 'loginCode' ? t("验证并登录") : phase === 'forgot' ? t("发送重置验证码") : phase === 'reset' ? t("重设密码") : mode === 'register' ? t("发送注册验证码") : loginMethod === 'code' ? t("发送登录验证码") : t("密码登录")}</Text><Ionicons name="arrow-forward" size={18} color={colors.gold} /></>}
        </Pressable>
        {phase === 'registerCode' || phase === 'loginCode' || phase === 'reset' ? <Pressable onPress={resend} disabled={submitBusy || codeCooldown.coolingDown} style={{alignItems:'center',paddingTop:15,opacity:codeCooldown.coolingDown?0.72:1}}><Text style={{color:colors.muted,fontSize:12}}>{codeCooldown.coolingDown ? t('{n} 秒后可重新发送', { n: codeCooldown.secondsLeft }) : t("\u6ca1\u6709\u6536\u5230\uff1f\u91cd\u65b0\u53d1\u9001\u9a8c\u8bc1\u7801")}</Text></Pressable> : null}
        {phase === 'form' && mode === 'login' && loginMethod === 'password' ? <Pressable onPress={() => {setPhase('forgot');setError('');}} style={{alignItems:'flex-end',paddingTop:15}}><Text style={{color:colors.muted,fontSize:12}}>{t("\u5fd8\u8bb0\u5bc6\u7801\uff1f")}</Text></Pressable> : null}
        {phase === 'forgot' || phase === 'reset' || phase === 'registerCode' || phase === 'loginCode' ? <Pressable onPress={() => {setPhase('form');setCode('');setError('');}} style={{alignItems:'center',paddingTop:15}}><Text style={{color:colors.muted,fontSize:12}}>{phase === 'registerCode' ? t('更换邮箱') : t('返回登录')}</Text></Pressable> : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 18 }}><View style={{ flex: 1, height: 1, backgroundColor: colors.line }} /><Text style={{ color: colors.muted, fontSize: 11 }}>{t("\u6216\u4f7f\u7528\u5176\u4ed6\u65b9\u5f0f")}</Text><View style={{ flex: 1, height: 1, backgroundColor: colors.line }} /></View>
        <Pressable onPress={signInWithGoogle} accessibilityRole="button" accessibilityLabel={t('Google 登录暂未开放')} style={({ pressed }) => ({ height: 52, borderRadius: 15, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 11, opacity: pressed ? 0.65 : 0.68 })}>
          <Ionicons name="logo-google" size={19} color="#4285F4" /><Text style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>{t('Google 登录暂未开放')}</Text>
        </Pressable>
      </View>
    </ScrollView>
  </KeyboardAvoidingView>;
}

function Field({ label, icon, placeholder, value, onChange, keyboardType, secure, accessory }: { label: string; icon: React.ComponentProps<typeof Ionicons>['name']; placeholder: string; value: string; onChange: (value: string) => void; keyboardType?: 'email-address'|'number-pad'; secure?: boolean; accessory?: React.ReactNode }) {
  return <View style={{ marginBottom: 16 }}><Text style={{ color: colors.ink, fontSize: 12, fontWeight: '700', marginBottom: 8 }}>{label}</Text><View style={{ height: 52, borderRadius: 13, borderWidth: 1, borderColor: colors.line, backgroundColor: colors.white, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 14, gap: 10 }}><Ionicons name={icon} size={19} color={colors.muted} /><TextInput value={value} onChangeText={onChange} placeholder={placeholder} placeholderTextColor="#A3AFA6" secureTextEntry={secure} keyboardType={keyboardType} autoCapitalize="none" autoCorrect={false} autoComplete="off" textContentType="none" style={{ flex: 1, height: '100%', color: colors.ink, fontSize: 14 }} />{accessory}</View></View>;
}
