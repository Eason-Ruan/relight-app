const {getDefaultConfig}=require('expo/metro-config');
const path=require('path');
// Product UI, business services and native module share this checkout.
const backend=path.resolve(__dirname,'..');
const config=getDefaultConfig(__dirname);
config.watchFolders=[backend];
// Both folders execute inside the frontend app. Resolve React/native dependencies
// from this app, avoiding a second React instance from the backend checkout.
config.resolver.disableHierarchicalLookup=true;
config.resolver.nodeModulesPaths=[path.join(__dirname,'node_modules')];
config.resolver.resolveRequest=(context,name,platform)=>{
  const entry={'@relight/mobile':'mobile.ts','@relight/cloud':'cloud.ts'}[name];
  const target=entry?path.join(backend,'src/integration',entry):name;
  return context.resolveRequest(context,target,platform);
};
module.exports=config;
