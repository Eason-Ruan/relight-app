import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Animated, Modal, Pressable, Text, View } from 'react-native';
import { colors } from './theme';
import { useReducedMotion } from './motion';

type Props = {
  visible: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  onCancel: () => void;
  onConfirm: () => void;
  busy?: boolean;
  danger?: boolean;
};

export function ConfirmDialog({ visible, title, description, confirmLabel, onCancel, onConfirm, busy = false, danger = true }: Props) {
  const reduced = useReducedMotion();
  const [entrance] = React.useState(() => new Animated.Value(0));
  React.useEffect(() => {
    if (visible) {
      entrance.stopAnimation();
      if (reduced) { entrance.setValue(1); return; }
      entrance.setValue(0);
      Animated.spring(entrance, { toValue: 1, damping: 19, stiffness: 240, mass: 0.85, useNativeDriver: true }).start();
    }
    return () => entrance.stopAnimation();
  }, [visible, reduced, entrance]);
  return <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onCancel}>
    <Animated.View style={{ flex: 1, justifyContent: 'center', paddingHorizontal: 28, backgroundColor: 'rgba(16, 27, 20, 0.42)', opacity: entrance }}>
      <Pressable accessibilityRole="button" accessibilityLabel="关闭弹窗" onPress={onCancel} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }} />
      <Animated.View style={{ backgroundColor: colors.paper, borderRadius: 25, padding: 23, borderWidth: 1, borderColor: colors.line, shadowColor: '#0B2114', shadowOffset: { width: 0, height: 12 }, shadowOpacity: 0.13, shadowRadius: 24, elevation: 10, transform: [{ translateY: entrance.interpolate({ inputRange: [0, 1], outputRange: [18, 0] }) }, { scale: entrance.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) }] }}>
        <View style={{ width: 48, height: 48, borderRadius: 15, backgroundColor: danger ? '#F9E9E6' : '#E8F1DD', alignItems: 'center', justifyContent: 'center', marginBottom: 17 }}>
          <Ionicons name={danger ? 'trash-outline' : 'information-circle-outline'} size={24} color={danger ? colors.danger : colors.success} />
        </View>
        <Text style={{ fontSize: 21, lineHeight: 28, fontWeight: '800', color: colors.ink }}>{title}</Text>
        <Text style={{ fontSize: 13, lineHeight: 21, color: colors.muted, marginTop: 9, marginBottom: 22 }}>{description}</Text>
        <Pressable disabled={busy} accessibilityRole="button" onPress={onConfirm} style={({ pressed }) => ({ minHeight: 50, borderRadius: 14, backgroundColor: danger ? colors.danger : colors.ink, alignItems: 'center', justifyContent: 'center', opacity: busy || pressed ? 0.65 : 1 })}>
          <Text style={{ color: colors.white, fontSize: 15, fontWeight: '700' }}>{busy ? '正在处理…' : confirmLabel}</Text>
        </Pressable>
        <Pressable disabled={busy} accessibilityRole="button" onPress={onCancel} style={{ minHeight: 48, alignItems: 'center', justifyContent: 'center', marginTop: 5 }}>
          <Text style={{ color: colors.ink, fontSize: 14, fontWeight: '700' }}>取消</Text>
        </Pressable>
      </Animated.View>
    </Animated.View>
  </Modal>;
}
