import { Stack, useLocalSearchParams } from 'expo-router';
import React from 'react';
import { AboutScreen } from '@/studio/about';
import { HelpScreen } from '@/studio/help';

export default function InfoScreen() {
  const { kind } = useLocalSearchParams<{ kind?: string }>();
  if (kind === 'about') {
    return <>
      <Stack.Screen options={{ title: '关于打光助手' }} />
      <AboutScreen />
    </>;
  }
  return <>
    <Stack.Screen options={{ title: '使用帮助' }} />
    <HelpScreen />
  </>;
}
