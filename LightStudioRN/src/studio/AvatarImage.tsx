import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import { Image, View } from 'react-native';
import { colors } from './theme';

export function AvatarImage({ uri, size }: { uri: string | null | undefined; size: number }) {
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const valid = typeof uri === 'string' && (/^data:image\/jpeg;base64,/.test(uri) || /^https?:\/\//.test(uri));
  if (valid && uri !== failedUri) return <Image key={uri?.slice(0, 64)} source={{ uri: uri! }} resizeMode="cover" onError={() => setFailedUri(uri!)} style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.line }} />;
  return <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: colors.ink, alignItems: 'center', justifyContent: 'center' }}>
    <Ionicons name="person" color={colors.gold} size={Math.round(size * 0.52)} />
  </View>;
}
