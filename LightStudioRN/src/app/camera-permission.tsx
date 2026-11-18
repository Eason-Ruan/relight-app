import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { Stack, router, useFocusEffect, useLocalSearchParams } from 'expo-router';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Linking, Pressable, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { createAuthorizedLiveProject, createLiveEntryFocus, type LiveEntryFocus } from '@/studio/live-entry';
import { useStudio } from '@/studio/store';
import { colors } from '@/studio/theme';
import { PrimaryButton } from '@/studio/ui';

export default function CameraPermissionScreen() {
  const { templateId } = useLocalSearchParams<{ templateId?: string }>();
  const store = useStudio();
  const services = useRef(store);
  useEffect(() => { services.current = store; }, [store]);
  const insets = useSafeAreaInsets();
  const focusedEntry = useRef<LiveEntryFocus | null>(null);
  const [permission, setPermission] = useState<ImagePicker.CameraPermissionResponse | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');

  const checkPermission = useCallback(async (entry: LiveEntryFocus, request = false) => {
    if (entry.running || !entry.isActive()) return;
    entry.running = true;
    setBusy(true); setMessage('');
    try {
      const result = await (request ? ImagePicker.requestCameraPermissionsAsync() : ImagePicker.getCameraPermissionsAsync());
      if (!entry.isActive()) return;
      setPermission(result);
      const id = await createAuthorizedLiveProject({
        granted: result.granted,
        isActive: entry.isActive,
        create: () => services.current.createProject('camera', templateId),
        remove: id => services.current.deleteProject(id),
      });
      if (id && entry.isActive()) {
        entry.cancel();
        router.replace({ pathname: '/editor/[id]', params: { id, fresh: '1', ...(templateId?{templateId}:{}) } });
      }
    } catch (cause) {
      if (entry.isActive()) setMessage(cause instanceof Error ? cause.message : '无法读取相机权限，请重试。');
    } finally {
      entry.running = false;
      if (entry.isActive()) setBusy(false);
    }
  }, [templateId]);

  useFocusEffect(useCallback(() => {
    const entry = createLiveEntryFocus();
    focusedEntry.current = entry;
    void Promise.resolve().then(() => checkPermission(entry));
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void checkPermission(entry);
    });
    return () => {
      entry.cancel();
      if (focusedEntry.current === entry) focusedEntry.current = null;
      subscription.remove();
    };
  }, [checkPermission]));

  const denied = permission?.status === 'denied';
  async function allowCamera() {
    const entry = focusedEntry.current;
    if (!entry?.isActive()) return;
    if (denied) {
      try { await Linking.openSettings(); }
      catch { if (entry.isActive()) setMessage('无法打开系统设置，请在设置中允许打光助手使用相机。'); }
    } else await checkPermission(entry, true);
  }
  function leave(destination: 'back' | 'photo') {
    focusedEntry.current?.cancel();
    if (destination === 'photo') router.replace({ pathname: '/source', params: { source: 'photo', ...(templateId ? { templateId } : {}) } });
    else router.back();
  }

  return <View style={{ flex: 1, backgroundColor: colors.paper, paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, 20) }}>
    <Stack.Screen options={{ headerShown: false }} />
    <View style={{ height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 20, gap: 13 }}>
      <Pressable accessibilityRole="button" accessibilityLabel="返回" onPress={() => leave('back')} style={{ width: 36, height: 36, borderRadius: 18, backgroundColor: colors.white, alignItems: 'center', justifyContent: 'center' }}><Ionicons name="chevron-back" size={21} color={colors.ink} /></Pressable>
      <Text style={{ color: colors.ink, fontSize: 17, fontWeight: '800' }}>从相机输入</Text>
    </View>
    <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 28, paddingBottom: 48 }}>
      <View style={{ width: 104, height: 104, borderRadius: 32, backgroundColor: colors.gold, justifyContent: 'center', alignItems: 'center', marginBottom: 32 }}><Ionicons name="camera-outline" size={46} color={colors.ink} /></View>
      <Text style={{ color: colors.ink, fontSize: 27, fontWeight: '800', textAlign: 'center' }}>开启相机，开始布光</Text>
      <Text style={{ color: colors.muted, fontSize: 13, lineHeight: 21, textAlign: 'center', marginTop: 13 }}>相机画面用于实时预览光效</Text>
      {denied ? <Text accessibilityRole="alert" style={{ color: colors.muted, fontSize: 12, lineHeight: 20, textAlign: 'center', marginTop: 16 }}>相机权限已关闭，请前往设置允许使用相机。</Text> : null}
      {message ? <Text accessibilityRole="alert" style={{ color: colors.danger, fontSize: 12, lineHeight: 20, textAlign: 'center', marginTop: 16 }}>{message}</Text> : null}
    </View>
    <View style={{ paddingHorizontal: 24, gap: 12 }}>
      {busy ? <ActivityIndicator color={colors.ink} style={{ marginBottom: 4 }} /> : null}
      <PrimaryButton title={busy ? '正在准备相机…' : denied ? '前往设置' : permission?.granted ? '进入实时布光' : '允许使用相机'} disabled={busy} onPress={() => { void allowCamera(); }} />
      <Pressable accessibilityRole="button" onPress={() => leave('photo')} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center' }}><Text style={{ color: colors.ink, fontSize: 13, fontWeight: '700' }}>先从照片导入</Text></Pressable>
    </View>
  </View>;
}
