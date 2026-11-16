module.exports = function (api) {
  api.cache(true);
  return {
    presets: [['babel-preset-expo', {worklets:false,reanimated:false}]],
    plugins: [
      'unplugin-typegpu/babel',
      ['react-native-worklets/plugin', {
        bundleMode:true,
        importForwarding:{moduleNames:['typegpu'],relativePaths:['modules/spatial-relight/src/depthart']},
      }],
    ],
  };
};
