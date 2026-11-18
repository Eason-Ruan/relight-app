import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { AccessibilityInfo, Animated, Easing, Text, View } from 'react-native';
import { useLocale } from './i18n';
import { colors } from './theme';

export const motion = {
  page: { duration: 220, offset: 7 },
  launch: { ignite: 380, pause: 180, clear: 340 },
} as const;

export function useReducedMotion() {
  const [reduced, setReduced] = React.useState(false);
  React.useEffect(() => {
    let active = true;
    void AccessibilityInfo.isReduceMotionEnabled().then(value => { if (active) setReduced(value); }).catch(() => {});
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduced);
    return () => { active = false; subscription.remove(); };
  }, []);
  return reduced;
}

/** The whole mark turns slowly so the motion stays visible at small sizes. */
export function RotatingBrandMark({ size = 64 }: { size?: number }) {
  const reduced = useReducedMotion();
  const [turn] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    if (reduced) { turn.stopAnimation(); turn.setValue(0); return; }
    turn.setValue(0);
    const loop = Animated.loop(Animated.timing(turn, {
      toValue: 1,
      duration: 24000,
      easing: Easing.linear,
      useNativeDriver: true,
    }));
    loop.start();
    return () => loop.stop();
  }, [reduced, turn]);
  const rotate = turn.interpolate({ inputRange: [0, 1], outputRange: ['-8deg', '352deg'] });
  return <Animated.View accessible={false} style={{ width: size, height: size, borderRadius: size * 0.3, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center', transform: [{ rotate }] }}>
    <Ionicons name="sunny" size={size * 0.55} color={colors.ink} />
  </Animated.View>;
}

/** Shared content reveal. Native navigation owns the screen transition. */
export function usePageReveal() {
  const reduced = useReducedMotion();
  const [progress] = React.useState(() => new Animated.Value(0));
  const reveal = React.useCallback(() => {
    progress.stopAnimation();
    if (reduced) { progress.setValue(1); return; }
    progress.setValue(0);
    Animated.timing(progress, {
      toValue: 1,
      duration: motion.page.duration,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    }).start();
  }, [progress, reduced]);
  return {
    reveal,
    style: {
      opacity: progress,
      transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [motion.page.offset, 0] }) }],
    },
  };
}

/** A single brand moment after the native splash; it never blocks interaction after dismissal. */
export function LaunchReveal() {
  const { t } = useLocale();
  const reduced = useReducedMotion();
  const [visible, setVisible] = React.useState(true);
  const [glow] = React.useState(() => new Animated.Value(0));
  const [cover] = React.useState(() => new Animated.Value(1));

  React.useEffect(() => {
    if (reduced) {
      glow.stopAnimation();
      cover.stopAnimation();
      Animated.timing(cover, { toValue: 0, duration: 0, useNativeDriver: true }).start(() => setVisible(false));
      return;
    }
    const sequence = Animated.sequence([
      Animated.timing(glow, { toValue: 1, duration: motion.launch.ignite, easing: Easing.out(Easing.cubic), useNativeDriver: true }),
      Animated.delay(motion.launch.pause),
      Animated.timing(cover, { toValue: 0, duration: motion.launch.clear, easing: Easing.inOut(Easing.cubic), useNativeDriver: true }),
    ]);
    sequence.start(({ finished }) => { if (finished) setVisible(false); });
    return () => sequence.stop();
  }, [cover, glow, reduced]);

  if (!visible) return null;
  const haloScale = glow.interpolate({ inputRange: [0, 1], outputRange: [0.55, 1.5] });
  const markScale = glow.interpolate({ inputRange: [0, 1], outputRange: [0.86, 1] });
  const titleOpacity = glow.interpolate({ inputRange: [0, 0.35, 1], outputRange: [0, 0, 1] });
  return <Animated.View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, zIndex: 2000, backgroundColor: colors.paper, alignItems: 'center', justifyContent: 'center', opacity: cover }}>
    <View style={{ width: 112, height: 112, justifyContent: 'center', alignItems: 'center' }}>
      <Animated.View style={{ position: 'absolute', width: 100, height: 100, borderRadius: 50, backgroundColor: colors.gold, opacity: glow.interpolate({ inputRange: [0, 1], outputRange: [0.12, 0.36] }), transform: [{ scale: haloScale }] }} />
      <Animated.View style={{ width: 68, height: 68, borderRadius: 23, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center', transform: [{ scale: markScale }] }}>
        <Ionicons name="sunny" size={37} color={colors.gold} />
      </Animated.View>
    </View>
    <Animated.Text style={{ opacity: titleOpacity, marginTop: 15, color: colors.ink, fontSize: 22, fontWeight: '800', letterSpacing: 2 }}>{t('打光助手')}</Animated.Text>
  </Animated.View>;
}

/** A light source that breathes while work is in progress; no progress is implied. */
export function LightLoading({ label = '正在准备工作台…', dark = false }: { label?: string; dark?: boolean }) {
  const reduced = useReducedMotion();
  const [progress] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    if (reduced) { progress.stopAnimation(); progress.setValue(0); return; }
    const loop = Animated.loop(Animated.sequence([
      Animated.timing(progress, { toValue: 1, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      Animated.timing(progress, { toValue: 0, duration: 900, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
    ]));
    loop.start();
    return () => loop.stop();
  }, [progress, reduced]);
  const scale = progress.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1.12] });
  const halo = progress.interpolate({ inputRange: [0, 1], outputRange: [0.28, 0.68] });
  return <View accessibilityRole="progressbar" accessibilityLabel={label} style={{ alignItems: 'center', justifyContent: 'center', padding: 24 }}>
    <View style={{ width: 78, height: 78, alignItems: 'center', justifyContent: 'center' }}>
      <Animated.View style={{ position: 'absolute', width: 72, height: 72, borderRadius: 36, backgroundColor: colors.gold, opacity: reduced ? 0.38 : halo, transform: [{ scale }] }} />
      <View style={{ width: 46, height: 46, borderRadius: 23, backgroundColor: colors.gold, alignItems: 'center', justifyContent: 'center' }}>
        <Ionicons name="sunny" size={25} color={colors.ink} />
      </View>
    </View>
    <Text style={{ color: dark ? colors.white : colors.muted, fontSize: 13, fontWeight: '700', marginTop: 9 }}>{label}</Text>
  </View>;
}
