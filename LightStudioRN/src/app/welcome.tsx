import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { resolveLocale, useLocale, type Locale } from '@/studio/i18n';
import { RotatingBrandMark } from '@/studio/motion';
import { colors } from '@/studio/theme';

const languageOptions: { value: Locale; label: string; detail: string }[] = [
  { value: 'zh-Hans', label: '简体中文', detail: 'Chinese (Simplified)' },
  { value: 'zh-Hant', label: '繁體中文', detail: 'Chinese (Traditional)' },
  { value: 'en', label: 'English', detail: 'English' },
];

const copy: Record<Locale, { greeting: string; heading: string; detail: string; continue: string; note: string }> = {
  'zh-Hans': { greeting: '你好', heading: '选择你的语言', detail: '让每一次布光，都从熟悉的表达开始。', continue: '继续', note: '稍后可在「权限与设置」中更改' },
  'zh-Hant': { greeting: '你好', heading: '選擇你的語言', detail: '讓每一次佈光，都從熟悉的表達開始。', continue: '繼續', note: '稍後可在「權限與設定」中更改' },
  en: { greeting: 'Hello', heading: 'Choose your language', detail: 'Make every lighting idea feel like your own.', continue: 'Continue', note: 'You can change this later in Settings' },
};

export default function WelcomeScreen() {
  const insets = useSafeAreaInsets();
  const { preference, hasSavedPreference, setPreference } = useLocale();
  const [selected, setSelected] = React.useState<Locale>(() => resolveLocale(hasSavedPreference ? preference : 'system'));
  const content = copy[selected];

  return <LinearGradient colors={['#11241B', '#203A2B', '#15251E']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ flex: 1 }}>
    <ScrollView contentContainerStyle={{ flexGrow: 1, paddingHorizontal: 25, paddingTop: insets.top + 20, paddingBottom: insets.bottom + 25 }} showsVerticalScrollIndicator={false}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ color: '#E3EBDD', fontSize: 11, fontWeight: '800', letterSpacing: 2.5 }}>LIGHTSTUDIO</Text>
        <Text style={{ color: '#A0B5A4', fontSize: 11, fontWeight: '700', letterSpacing: 1.2 }}>01 / 02</Text>
      </View>

      <View style={{ flex: 1, justifyContent: 'center', minHeight: 225, paddingVertical: 25 }}>
        <View style={{ width: 112, height: 112, alignItems: 'center', justifyContent: 'center', marginBottom: 20 }}>
          <View style={{ position: 'absolute', width: 108, height: 108, borderRadius: 54, backgroundColor: 'rgba(221,251,115,0.12)' }} />
          <RotatingBrandMark size={86} />
        </View>
        <Text style={{ color: colors.gold, fontSize: 49, fontWeight: '800', letterSpacing: -1.3 }}>{content.greeting}</Text>
        <Text style={{ color: colors.white, fontSize: 29, fontWeight: '800', marginTop: 8, letterSpacing: -0.4 }}>{content.heading}</Text>
        <Text style={{ color: '#B8CAB9', fontSize: 13, lineHeight: 20, marginTop: 10 }}>{content.detail}</Text>
      </View>

      <View style={{ gap: 10, marginBottom: 25 }}>
        {languageOptions.map((option) => {
          const active = selected === option.value;
          return <Pressable key={option.value} onPress={() => setSelected(option.value)} accessibilityRole="radio" accessibilityState={{ selected: active }} accessibilityLabel={option.label} style={({ pressed }) => ({ minHeight: 69, borderRadius: 17, borderWidth: active ? 1.5 : 1, borderColor: active ? colors.gold : 'rgba(255,255,255,0.18)', backgroundColor: active ? 'rgba(221,251,115,0.11)' : 'rgba(255,255,255,0.055)', flexDirection: 'row', alignItems: 'center', paddingHorizontal: 17, opacity: pressed ? 0.76 : 1 })}>
            <View style={{ flex: 1 }}>
              <Text style={{ color: colors.white, fontSize: 17, fontWeight: '700' }}>{option.label}</Text>
              {option.detail !== option.label ? <Text style={{ color: '#9EB0A0', fontSize: 11, marginTop: 3 }}>{option.detail}</Text> : null}
            </View>
            <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 1.5, borderColor: active ? colors.gold : '#8FA393', backgroundColor: active ? colors.gold : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
              {active ? <Ionicons name="checkmark" size={14} color={colors.ink} /> : null}
            </View>
          </Pressable>;
        })}
      </View>

      <Pressable onPress={() => setPreference(selected)} accessibilityRole="button" accessibilityLabel={content.continue} style={({ pressed }) => ({ height: 58, borderRadius: 17, backgroundColor: colors.gold, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 12, opacity: pressed ? 0.82 : 1 })}>
        <Text style={{ color: colors.ink, fontSize: 17, fontWeight: '800' }}>{content.continue}</Text>
        <Ionicons name="arrow-forward" size={20} color={colors.ink} />
      </Pressable>
      <Text style={{ color: '#9CAD9E', fontSize: 11, textAlign: 'center', marginTop: 16 }}>{content.note}</Text>
    </ScrollView>
  </LinearGradient>;
}
