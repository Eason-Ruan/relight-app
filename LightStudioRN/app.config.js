const { expo } = require('./app.json');

const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim();
const idMatch = iosClientId?.match(/^([A-Za-z0-9-]+)\.apps\.googleusercontent\.com$/);
// Personal teams can sign a local-only build alongside the technical demo.
const localBundleId = process.env.LIGHTSTUDIO_LOCAL_BUNDLE_ID?.trim();

module.exports = {
  ...expo,
  ios: {
    ...expo.ios, usesAppleSignIn: !localBundleId,
    ...(localBundleId ? {bundleIdentifier: localBundleId} : {}),
    infoPlist: {
      NSCameraUsageDescription: '用于本机 AR 空间定位和实时补光。',
      UIRequiresFullScreen: true,
      ...expo.ios?.infoPlist,
      ...(process.env.LIGHTSTUDIO_ALLOW_LOCAL_HTTP === '1' ? {
        NSLocalNetworkUsageDescription: '连接同一局域网中的小组开发服务器。',
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: true },
      } : {}),
    },
  },
  plugins: [
    ['expo-build-properties', { ios: { deploymentTarget: '26.0' } }],
    './scripts/with-product-models.cjs',
    ...(localBundleId ? [] : ['expo-apple-authentication']),
    'expo-secure-store',
    'expo-sqlite',
    ...expo.plugins.filter((plugin) => plugin !== '@react-native-google-signin/google-signin'),
    ...(idMatch ? [[
      '@react-native-google-signin/google-signin',
      { iosUrlScheme: `com.googleusercontent.apps.${idMatch[1]}` },
    ]] : []),
  ],
};
