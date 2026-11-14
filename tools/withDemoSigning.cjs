const { withEntitlementsPlist } = require('expo/config-plugins');

// The Apple authentication plugin always adds its entitlement, even in an offline demo.
module.exports = config => withEntitlementsPlist(config, mod => {
  if (!mod.ios?.usesAppleSignIn) delete mod.modResults['com.apple.developer.applesignin'];
  return mod;
});
