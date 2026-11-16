const {withEntitlementsPlist, withPodfile} = require('expo/config-plugins');

module.exports = config => {
  if (process.env.LIGHTSTUDIO_LOCAL_BUNDLE_ID?.trim()) {
    // SDK 58 also applies Apple Authentication's default plugin automatically.
    config = withEntitlementsPlist(config, mod => {
      delete mod.modResults['com.apple.developer.applesignin'];
      return mod;
    });
  }
  return withPodfile(config, mod => {
    const setting = "ENV['SPATIAL_RELIGHT_PRODUCT_MODELS'] = '1'";
    if (!mod.modResults.contents.includes(setting)) {
      mod.modResults.contents = setting + '\n' + mod.modResults.contents;
    }
    return mod;
  });
};
