import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import { router, useFocusEffect } from 'expo-router';
import React from 'react';
import { Animated, Image, Pressable, StyleProp, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LightingProject, LightingTemplate, sourceNames } from './data';
import { formatDateTime } from './format';
import { useLocale } from './i18n';
import { usePageReveal } from './motion';
import { useStudio } from './store';
import { colors, scenePalettes } from './theme';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

export function Page({ children, tab = false }: { children: React.ReactNode; tab?: boolean }) {
  const insets = useSafeAreaInsets();
  const { reveal, style } = usePageReveal();
  useFocusEffect(React.useCallback(() => { reveal(); }, [reveal]));
  return (
    <Animated.ScrollView style={[{ flex: 1, backgroundColor: colors.paper }, style]} contentContainerStyle={{ paddingHorizontal: 20, paddingTop: tab ? insets.top + 16 : 20, paddingBottom: (tab ? 90 : 32) + insets.bottom }} keyboardShouldPersistTaps="handled">
      {children}
    </Animated.ScrollView>
  );
}

export function PageTitle({ title, subtitle }: { title: string; subtitle?: string }) {
  return <View style={{ marginBottom: 22 }}><Text style={styles.pageTitle}>{title}</Text>{subtitle ? <Text style={styles.subtitle}>{subtitle}</Text> : null}</View>;
}

export function PrimaryButton({ title, onPress, icon, light = false, disabled = false }: { title: string; onPress: () => void; icon?: IconName; light?: boolean; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.primaryButton, light && { backgroundColor: colors.gold }, disabled && { opacity: 0.5 }, pressed && { opacity: 0.82 }]}>
    <Text style={[styles.primaryButtonText, light && { color: colors.ink }]}>{title}</Text>{icon ? <Ionicons name={icon} size={17} color={light ? colors.ink : colors.white} /> : null}
  </Pressable>;
}

export function SectionHeader({ title, action, onAction }: { title: string; action?: string; onAction?: () => void }) {
  return <View style={styles.sectionHeader}><Text style={styles.sectionTitle}>{title}</Text>{action ? <Pressable onPress={onAction} accessibilityRole="button"><Text style={styles.sectionAction}>{action}  ›</Text></Pressable> : null}</View>;
}

export function SceneArtwork({ styleId = 'soft', height = 150, radius = 18, children }: { styleId?: string; height?: number; radius?: number; children?: React.ReactNode }) {
  const palette = scenePalettes[styleId] ?? scenePalettes.soft;
  return <View style={{ height, borderRadius: radius, overflow: 'hidden', backgroundColor: palette[1] }}>
    <LinearGradient colors={palette} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={StyleSheet.absoluteFill} />
    <View style={{ position: 'absolute', width: height * 1.3, height: height * 1.3, borderRadius: height, backgroundColor: 'rgba(242,188,102,0.24)', left: -height * 0.45, top: -height * 0.64 }} />
    <View style={{ position: 'absolute', width: height * 0.39, height: height * 0.64, borderRadius: height * 0.22, backgroundColor: 'rgba(222,205,185,0.72)', alignSelf: 'center', bottom: -height * 0.14 }} />
    <View style={{ position: 'absolute', width: height * 0.29, height: height * 0.29, borderRadius: height * 0.15, backgroundColor: '#D6BFA9', alignSelf: 'center', top: height * 0.29 }} />
    {children}
  </View>;
}

export function ProjectCard({ project, onOpen, onMenu }: { project: LightingProject; onOpen: () => void; onMenu?: () => void }) {
  const { t, locale } = useLocale();
  return <Pressable onPress={onOpen} style={({ pressed }) => [styles.projectCard, pressed && { opacity: 0.78 }]} accessibilityRole="button" accessibilityLabel={project.name}>
    {project.previewUri
      ? <Image source={{ uri: project.previewUri }} style={{ width: 65, height: 65, borderRadius: 11, backgroundColor: '#E7E9E2' }} resizeMode="cover" />
      : <View style={{ width: 65 }}><SceneArtwork styleId={project.style} height={65} radius={11} /></View>}
    <View style={{ flex: 1, gap: 5 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Text numberOfLines={1} style={[styles.projectName, { flexShrink: 1 }]}>{project.name}</Text>
        <View
          accessibilityLabel={project.syncState === 'conflict' ? t('同步冲突') : project.syncState === 'synced' ? t('已同步') : t('待同步')}
          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: project.syncState === 'synced' ? '#62A477' : project.syncState === 'conflict' ? colors.danger : '#E0A03C' }}
        />
      </View>
      <Text style={styles.meta}>{t(sourceNames[project.source])} · {t('projects.createdAt')} {formatDateTime(project.createdAt, locale)}</Text>
    </View>
    {onMenu ? <Pressable onPress={onMenu} hitSlop={12} accessibilityRole="button" accessibilityLabel={`${project.name} 的更多操作`}><Ionicons name="ellipsis-horizontal" size={20} color={colors.muted} /></Pressable> : <View style={styles.statusPill}><Text style={styles.statusText}>{t('项目')}</Text></View>}
  </Pressable>;
}

export function FavoriteButton({ templateId, size = 20, card = false, style }: { templateId: string; size?: number; card?: boolean; style?: StyleProp<ViewStyle> }) {
  const store = useStudio();
  const { t } = useLocale();
  const favorite = store.favorites.includes(templateId);
  const [shake] = React.useState(() => new Animated.Value(0));
  const [offlineHint, setOfflineHint] = React.useState(false);
  const hintTimer = React.useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  React.useEffect(() => () => { if (hintTimer.current) clearTimeout(hintTimer.current); }, []);
  const toggle = () => {
    if (store.toggleFavorite(templateId)) return;
    Animated.sequence([
      Animated.timing(shake, { toValue: -5, duration: 55, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 5, duration: 70, useNativeDriver: true }),
      Animated.timing(shake, { toValue: -4, duration: 70, useNativeDriver: true }),
      Animated.timing(shake, { toValue: 4, duration: 70, useNativeDriver: true }),
      Animated.spring(shake, { toValue: 0, damping: 10, stiffness: 250, useNativeDriver: true }),
    ]).start();
    setOfflineHint(true);
    if (hintTimer.current) clearTimeout(hintTimer.current);
    hintTimer.current = setTimeout(() => setOfflineHint(false), 1600);
  };
  return <View pointerEvents="box-none" style={[{ width: size + 12, height: size + 12, alignItems: 'flex-end', zIndex: 10 }, style]}>
    {offlineHint ? <View pointerEvents="none" style={{ position: 'absolute', right: 0, top: size + 15, width: 112, borderRadius: 9, paddingHorizontal: 9, paddingVertical: 6, backgroundColor: 'rgba(26,36,30,0.82)', zIndex: 20 }}><Text numberOfLines={1} style={{ color: colors.white, fontSize: 10, textAlign: 'center' }}>{t('离线时无法收藏')}</Text></View> : null}
    <Animated.View style={{ transform: [{ translateX: shake }] }}>
      <Pressable onPress={toggle} hitSlop={8} accessibilityRole="button" accessibilityLabel={favorite ? t('取消收藏') : t('收藏模板')} style={{ width: size + 12, height: size + 12, borderRadius: (size + 12) / 2, backgroundColor: card ? 'rgba(255,255,255,0.90)' : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name={favorite ? 'heart' : 'heart-outline'} size={size} color={favorite ? colors.danger : colors.ink} />
      </Pressable>
    </Animated.View>
  </View>;
}

export function TemplateCard({ template, compact = false }: { template: LightingTemplate; compact?: boolean }) {
  const { t, locale } = useLocale();
  return <View style={[styles.templateCard, compact && { width: 164 }]}>
    <Pressable accessibilityRole="button" onPress={() => router.push({ pathname: '/template/[id]', params: { id: template.id } })}>
      <SceneArtwork styleId={template.style} height={compact ? 116 : 142} radius={13} />
    </Pressable>
    <FavoriteButton templateId={template.id} card style={styles.favoriteButton} />
    <Pressable onPress={() => router.push({ pathname: '/template/[id]', params: { id: template.id } })} style={{ paddingTop: 9 }}>
      <Text style={styles.templateName} numberOfLines={1}>{t(template.name)}</Text>
      <Text style={styles.meta}>{t(template.category)} · {t('{n} 盏光源', { n: template.lightCount })}</Text>
      {template.isPersonal && template.updatedAt ? <Text style={styles.meta} numberOfLines={1}>{formatDateTime(template.updatedAt, locale)}</Text> : null}
    </Pressable>
  </View>;
}

export function EmptyState({ icon = 'sparkles-outline', title, description }: { icon?: IconName; title: string; description: string }) {
  return <View style={styles.empty}><Ionicons name={icon} size={31} color={colors.muted} /><Text style={styles.emptyTitle}>{title}</Text><Text style={styles.emptyDescription}>{description}</Text></View>;
}

export function RowButton({ title, detail, icon, onPress }: { title: string; detail?: string; icon: IconName; onPress: () => void }) {
  return <Pressable onPress={onPress} accessibilityRole="button" style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>
    <View style={styles.rowIcon}><Ionicons name={icon} size={20} color={colors.ink} /></View>
    <View style={{ flex: 1 }}><Text style={styles.rowTitle}>{title}</Text>{detail ? <Text style={styles.meta}>{detail}</Text> : null}</View>
    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
  </Pressable>;
}

export function HeaderBack({ fallback = '/(tabs)/profile' }: { fallback?: '/(tabs)/profile' | '/(tabs)' | '/(tabs)/library' }) {
  return <Pressable accessibilityRole="button" accessibilityLabel="返回" hitSlop={10} onPress={() => (router.canGoBack() ? router.back() : router.replace(fallback))} style={({ pressed }) => [{ paddingRight: 8, paddingVertical: 4 }, pressed && { opacity: 0.6 }]}>
    <Ionicons name="chevron-back" size={24} color={colors.ink} />
  </Pressable>;
}

export function SettingRow({ title, detail, icon, onPress, danger = false }: { title: string; detail?: string; icon: IconName; onPress: () => void; danger?: boolean }) {
  return <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={detail ? `${title}，${detail}` : title} style={({ pressed }) => [styles.row, pressed && { opacity: 0.7 }]}>
    <View style={styles.rowIcon}><Ionicons name={icon} size={19} color={danger ? colors.danger : colors.ink} /></View>
    <View style={{ flex: 1 }}><Text style={[styles.rowTitle, danger && { color: colors.danger }]}>{title}</Text></View>
    {detail ? <Text numberOfLines={1} style={styles.rowDetail}>{detail}</Text> : null}
    <Ionicons name="chevron-forward" size={16} color={colors.muted} />
  </Pressable>;
}

export const styles = StyleSheet.create({
  pageTitle: { color: colors.ink, fontSize: 31, fontWeight: '800', letterSpacing: -0.5 },
  subtitle: { color: colors.muted, fontSize: 13, marginTop: 4 },
  primaryButton: { minHeight: 50, paddingHorizontal: 18, borderRadius: 14, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 9 },
  primaryButtonText: { color: colors.white, fontSize: 15, fontWeight: '700' },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 },
  sectionTitle: { color: colors.ink, fontSize: 18, fontWeight: '700' },
  sectionAction: { color: colors.muted, fontSize: 12, fontWeight: '600' },
  projectCard: { backgroundColor: colors.white, padding: 9, borderRadius: 17, flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderColor: colors.line },
  projectName: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  meta: { color: colors.muted, fontSize: 11, marginTop: 3 },
  statusPill: { borderRadius: 20, backgroundColor: '#EEF6D7', paddingHorizontal: 8, paddingVertical: 5 },
  statusText: { color: '#42633D', fontSize: 11, fontWeight: '700' },
  templateCard: { backgroundColor: colors.white, borderRadius: 18, padding: 8, flex: 1 },
  favoriteButton: { position: 'absolute', top: 16, right: 16 },
  templateName: { color: colors.ink, fontSize: 14, fontWeight: '700' },
  empty: { alignItems: 'center', justifyContent: 'center', paddingHorizontal: 22, paddingVertical: 38, backgroundColor: colors.white, borderRadius: 19 },
  emptyTitle: { color: colors.ink, fontSize: 16, fontWeight: '700', marginTop: 12 },
  emptyDescription: { color: colors.muted, fontSize: 12, textAlign: 'center', marginTop: 5, lineHeight: 18 },
  row: { paddingHorizontal: 16, paddingVertical: 14, flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: colors.white },
  rowIcon: { width: 36, height: 36, borderRadius: 11, backgroundColor: '#F2F3EE', alignItems: 'center', justifyContent: 'center' },
  rowTitle: { color: colors.ink, fontSize: 14, fontWeight: '600' },
  rowDetail: { color: colors.muted, fontSize: 12, maxWidth: 150, textAlign: 'right' },
});
