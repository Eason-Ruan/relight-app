import type { ExpoConfig } from 'expo/config';

const config: ExpoConfig = {
  name: 'Relight',
  slug: 'relight-app',
  version: '0.1.0',
  scheme: 'relightapp',
  orientation: 'default',
  userInterfaceStyle: 'dark',
  ios: {
    bundleIdentifier: 'com.easonruan.relightapp',
    supportsTablet: false,
    usesAppleSignIn: Boolean(process.env.EXPO_PUBLIC_API_URL?.trim()),
    infoPlist: {
      NSCameraUsageDescription: '用于空间定位、深度推理与实时虚拟补光。',
      UIRequiresFullScreen: true
    }
  },
  plugins: [
    'expo-dev-client',
    './tools/withDemoSigning.cjs',
    './tools/withDemoDepthART.cjs',
    'expo-apple-authentication',
    'expo-secure-store',
    ['expo-build-properties', { ios: { deploymentTarget: '26.0' } }]
  ]
};

export default config;
