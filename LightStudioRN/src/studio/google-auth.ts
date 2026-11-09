import Constants from 'expo-constants';
import { Platform } from 'react-native';

export type GoogleAccount = { id: string; name: string; email: string; photo: string | null };

const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim();
const validClientId = Boolean(iosClientId && /^[A-Za-z0-9-]+\.apps\.googleusercontent\.com$/.test(iosClientId));

function getModule() {
  if (Platform.OS !== 'ios') throw new Error('目前只配置了 iOS Google 登录。');
  if (!validClientId) throw new Error('Google 登录尚未启用，请联系项目成员完成配置。');
  if (Constants.appOwnership === 'expo') throw new Error('请安装支持 Google 登录的 iOS 开发版。');
  // 放在运行时加载，让没有 Google 原生模块的 Expo Go 仍能展示前端页面。
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require('@react-native-google-signin/google-signin') as typeof import('@react-native-google-signin/google-signin');
}

function configure() {
  const module = getModule();
  module.GoogleSignin.configure({ iosClientId });
  return module;
}

function accountFromResponse(user: { id: string; name: string | null; email: string; photo: string | null }): GoogleAccount {
  return { id: user.id, name: user.name || user.email.split('@')[0], email: user.email, photo: user.photo };
}

export async function googleSignIn(): Promise<GoogleAccount | null> {
  const { GoogleSignin, isSuccessResponse } = configure();
  const response = await GoogleSignin.signIn();
  return isSuccessResponse(response) ? accountFromResponse(response.data.user) : null;
}

export async function restoreGoogleSignIn(): Promise<GoogleAccount | null> {
  if (Platform.OS !== 'ios' || !validClientId || Constants.appOwnership === 'expo') return null;
  const { GoogleSignin } = configure();
  const response = await GoogleSignin.signInSilently();
  return response.type === 'success' ? accountFromResponse(response.data.user) : null;
}

export async function googleSignOut(): Promise<void> {
  const { GoogleSignin } = configure();
  await GoogleSignin.signOut();
}
