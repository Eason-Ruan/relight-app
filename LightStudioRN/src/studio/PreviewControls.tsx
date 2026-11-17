import type {ReactNode} from 'react';
import {StyleSheet, View} from 'react-native';
import {useSafeAreaInsets} from 'react-native-safe-area-context';

export function PreviewControls({fullscreen, children}: {fullscreen: boolean; children: ReactNode}) {
  const insets = useSafeAreaInsets();
  // In embedded mode the workbench already positions the preview inside the safe area.
  return <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, fullscreen && insets]}>
    {children}
  </View>;
}
