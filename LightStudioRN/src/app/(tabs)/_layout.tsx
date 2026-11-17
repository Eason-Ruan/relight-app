import { Ionicons } from '@expo/vector-icons';
import { Tabs } from 'expo-router';
import { useLocale } from '@/studio/i18n';
import { colors } from '@/studio/theme';

export default function TabsLayout() {
  const { t } = useLocale();
  return <Tabs screenOptions={{ headerShown: false, tabBarActiveTintColor: colors.ink, tabBarInactiveTintColor: colors.muted, tabBarStyle: { backgroundColor: colors.white, borderTopColor: colors.line, height: 82, paddingTop: 9, paddingBottom: 22 }, tabBarLabelStyle: { fontSize: 11, fontWeight: '600' } }}>
    <Tabs.Screen name="index" options={{ title: t('项目'), tabBarIcon: ({ color, focused }) => <Ionicons name={focused ? 'albums' : 'albums-outline'} size={23} color={typeof color === 'string' ? color : colors.ink} /> }} />
    <Tabs.Screen name="library" options={{ title: t('资产库'), tabBarIcon: ({ color, focused }) => <Ionicons name={focused ? 'grid' : 'grid-outline'} size={23} color={typeof color === 'string' ? color : colors.ink} /> }} />
    <Tabs.Screen name="profile" options={{ title: t('个人'), tabBarIcon: ({ color, focused }) => <Ionicons name={focused ? 'person-circle' : 'person-circle-outline'} size={23} color={typeof color === 'string' ? color : colors.ink} /> }} />
  </Tabs>;
}
