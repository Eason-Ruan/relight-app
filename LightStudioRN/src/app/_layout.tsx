import { Ionicons } from '@expo/vector-icons';
import { SplashScreen, Stack, router } from 'expo-router';
import * as NativeSplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { Animated, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LocaleProvider, useLocale } from '@/studio/i18n';
import { LaunchReveal } from '@/studio/motion';
import { StudioProvider, useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});
NativeSplashScreen.setOptions({ duration: 420, fade: true });


export default function RootLayout() {
  return <LocaleProvider>
    <StudioProvider>
      <AppNavigator />
    </StudioProvider>
  </LocaleProvider>;
}

function AppNavigator() {
  const store = useStudio();
  const { t, ready: localeReady, languageConfirmedThisLaunch } = useLocale();
  const entered = store.accessMode !== 'signedOut';
  const needsLanguage = !entered && !languageConfirmedThisLaunch;

  useEffect(() => {
    if (store.ready && store.authReady && localeReady) SplashScreen.hideAsync().catch(() => {});
  }, [store.ready, store.authReady, localeReady]);

  if (!store.ready || !store.authReady || !localeReady) return null;

  return (
    <View style={{ flex: 1 }}>
      <StatusBar style={needsLanguage ? 'light' : 'dark'} />
      <Stack screenOptions={{
        headerStyle: { backgroundColor: colors.paper },
        headerTintColor: colors.ink,
        headerTitleStyle: { fontWeight: '700' },
        headerShadowVisible: false,
        contentStyle: { backgroundColor: colors.paper },
        headerBackVisible: false,
        headerLeft: () => <NavigationBackButton label={t('返回')} />,
      }}>
        <Stack.Protected guard={entered}>
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="projects" options={{ title: t('我的项目') }} />
          <Stack.Screen name="profile-edit" options={{ title: t('个人资料') }} />
          <Stack.Screen name="source" options={{ title: t('新建项目') }} />
          <Stack.Screen name="camera-permission" options={{ headerShown: false }} />
          <Stack.Screen name="template/[id]" options={{ title: t('模板详情') }} />
          <Stack.Screen name="editor/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="result/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="saved" options={{ headerShown: false }} />
          <Stack.Screen name="guide/[id]" options={{ title: t('灯位参考') }} />
          <Stack.Screen name="export/[id]" options={{ title: t('导出效果') }} />
          <Stack.Screen name="info" />
          <Stack.Screen name="settings" />
          <Stack.Screen name="upload-projects" />
          <Stack.Screen name="account-security" />
          <Stack.Screen name="permissions" />
          <Stack.Screen name="about" options={{ title: t('关于打光助手') }} />
        </Stack.Protected>
        <Stack.Protected guard={needsLanguage}>
          <Stack.Screen name="welcome" options={{ headerShown: false }} />
        </Stack.Protected>
        <Stack.Protected guard={!needsLanguage}>
          <Stack.Screen name="auth" options={{ headerShown: false }} />
        </Stack.Protected>
      </Stack>
      <NetworkStatusBanner />
      <LaunchReveal />
    </View>
  );
}

function NetworkStatusBanner() {
  const store = useStudio();
  const { t } = useLocale();
  const insets = useSafeAreaInsets();
  const [translateY] = useState(() => new Animated.Value(-54));
  const [opacity] = useState(() => new Animated.Value(0));
  const [scale] = useState(() => new Animated.Value(0.98));
  const visible = store.networkNotice !== null;

  useEffect(() => {
    if (visible) {
      scale.setValue(0.98);
      Animated.parallel([
        Animated.spring(translateY, { toValue: 0, damping: 18, stiffness: 180, mass: 0.8, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: true }),
        Animated.spring(scale, { toValue: 1, damping: 14, stiffness: 220, mass: 0.7, useNativeDriver: true }),
      ]).start();
    } else {
      Animated.parallel([
        Animated.timing(translateY, { toValue: -54, duration: 320, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 0, duration: 240, useNativeDriver: true }),
      ]).start();
    }
  }, [opacity, scale, store.networkNotice, translateY, visible]);

  const offline = store.networkNotice === 'offline';
  const syncing = store.networkNotice === 'syncing';
  const text = offline
    ? t('目前为本地状态，联网后可手动上传项目与方案')
    : syncing
      ? t('正在上传项目与方案…')
      : store.networkNotice === 'synced'
        ? t('项目与方案已上传到云端')
        : t('网络已恢复，请手动上传本机改动');
  const foreground = offline ? '#B86500' : '#237A45';
  const background = offline ? 'rgba(255,245,224,0.97)' : 'rgba(231,247,235,0.97)';

  return (
    <Animated.View
      pointerEvents="none"
      accessibilityLiveRegion="polite"
      style={{ position: 'absolute', top: insets.top + 5, left: 14, right: 14, minHeight: 34, zIndex: 1000, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 8, alignItems: 'center', justifyContent: 'center', backgroundColor: background, opacity, transform: [{ translateY }, { scale }], shadowColor: '#13231A', shadowOpacity: 0.12, shadowRadius: 9, shadowOffset: { width: 0, height: 3 }, elevation: 5 }}
    >
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.78} style={{ color: foreground, fontSize: 12, lineHeight: 17, fontWeight: '700' }}>{text}</Text>
    </Animated.View>
  );
}

function NavigationBackButton({ label }: { label: string }) {
  return <Pressable accessibilityRole="button" accessibilityLabel={label} hitSlop={10} onPress={() => router.canGoBack() ? router.back() : router.replace('/(tabs)')} style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.65 : 1 })}><Ionicons name="chevron-back" size={21} color={colors.ink} /></Pressable>;
}
