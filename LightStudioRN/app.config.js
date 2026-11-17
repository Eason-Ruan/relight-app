const { expo } = require('./app.json');

const iosClientId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID?.trim();
const idMatch = iosClientId?.match(/^([A-Za-z0-9-]+)\.apps\.googleusercontent\.com$/);
// Personal teams can sign a local-only build alongside the technical demo.
const localBundleId = process.env.LIGHTSTUDIO_LOCAL_BUNDLE_ID?.trim();

module.exports = {
  ...expo,
  ios: {
    ...expo.ios, usesAppleSignIn: false,
    ...(localBundleId ? {bundleIdentifier: localBundleId} : {}),
    entitlements: {
      ...expo.ios?.entitlements,
      'keychain-access-groups': [`$(AppIdentifierPrefix)${localBundleId || expo.ios.bundleIdentifier}`],
    },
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
    ['expo-build-properties', { ios: { deploymentTarget: '18.0' } }],
    './scripts/with-product-models.cjs',
    ['expo-location', { locationWhenInUsePermission: '仅在你点击“使用当前位置”时读取位置，用于填写个人资料中的地区。' }],
    ['expo-media-library', {
      photosPermission: '允许打光助手读取照片，用于预览和管理导出结果。',
      savePhotosPermission: '允许打光助手将拍摄的补光照片、视频和导出效果保存到系统相册。',
    }],
    'expo-secure-store',
    'expo-sqlite',
    ...expo.plugins.filter((plugin) => plugin !== '@react-native-google-signin/google-signin'),
    ...(idMatch ? [[
      '@react-native-google-signin/google-signin',
      { iosUrlScheme: `com.googleusercontent.apps.${idMatch[1]}` },
    ]] : []),
  ],
};
