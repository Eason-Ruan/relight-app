import { SplashScreen, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { StudioProvider, useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';

SplashScreen.preventAutoHideAsync().catch(() => {});

export default function RootLayout() {
  return <StudioProvider>
    <StatusBar style="dark" />
    <AppNavigator />
  </StudioProvider>;
}

function AppNavigator() {
  const store = useStudio();
  const entered = store.accessMode !== 'signedOut';

  useEffect(() => {
    if (store.ready && store.authReady) SplashScreen.hideAsync().catch(() => {});
  }, [store.ready, store.authReady]);

  if (!store.ready || !store.authReady) return null;

  return (
    <Stack screenOptions={{ headerStyle: { backgroundColor: colors.paper }, headerTintColor: colors.ink, headerTitleStyle: { fontWeight: '700' }, headerShadowVisible: false, contentStyle: { backgroundColor: colors.paper }, headerBackButtonDisplayMode: 'minimal' }}>
      <Stack.Protected guard={entered}>
        <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
        <Stack.Screen name="projects" options={{ title: '我的项目' }} />
        <Stack.Screen name="cloud" options={{ title: '账号与云备份' }} />
        <Stack.Screen name="auth-required" options={{ title: '登录后使用' }} />
        <Stack.Screen name="source" options={{ title: '新建项目' }} />
        <Stack.Screen name="camera-permission" options={{ headerShown: false }} />
        <Stack.Screen name="template/[id]" options={{ title: '模板详情' }} />
        <Stack.Screen name="editor/[id]" options={{ headerShown: false }} />
        <Stack.Screen name="guide/[id]" options={{ title: '灯位参考' }} />
        <Stack.Screen name="export/[id]" options={{ title: '导出效果' }} />
        <Stack.Screen name="info" />
        <Stack.Screen name="about" options={{ title: '关于打光助手' }} />
      </Stack.Protected>
      <Stack.Screen name="auth" options={{ headerShown: false }} />
    </Stack>
  );
}
