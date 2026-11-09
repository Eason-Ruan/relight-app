import * as Apple from 'expo-apple-authentication';
import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { createAppleSession } from './apple-session';

export { type AppleAccount } from './apple-session';
let client: ReturnType<typeof createAppleSession> | undefined;
export function appleSession() {
  if (client) return client;
  const url = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (!url) throw new Error('尚未配置 EXPO_PUBLIC_API_URL，请先连接小组登录服务器。');
  const key = async () => 'lightstudio.apple.' + await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, new URL(url).origin);
  const options = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY, keychainService: 'lightstudio.apple.v1' };
  client = createAppleSession({
    url, allowLocalHttp: __DEV__,
    vault: {
      read: async () => SecureStore.getItemAsync(await key(), options),
      write: async value => SecureStore.setItemAsync(await key(), value, options),
      clear: async () => SecureStore.deleteItemAsync(await key(), options),
    },
    identity: async (nonce, state) => {
      if (Platform.OS !== 'ios' || !await Apple.isAvailableAsync()) throw new Error('Apple 登录需要支持此功能的 iPhone。');
      if (Constants.appOwnership === 'expo') throw new Error('请使用小组 iOS 开发构建，确保 Bundle ID 与服务器匹配。');
      const result = await Apple.signInAsync({ nonce, state, requestedScopes: [] });
      return { identityToken: result.identityToken, state: result.state };
    },
  });
  return client;
}
export async function restoreAppleSession() {
  if (Platform.OS !== 'ios' || !process.env.EXPO_PUBLIC_API_URL) return null;
  return appleSession().restore();
}
