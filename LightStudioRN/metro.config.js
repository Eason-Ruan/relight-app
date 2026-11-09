const {getDefaultConfig}=require('expo/metro-config');
const path=require('path');
const {backendPath}=require('./relight.config.json');
const backend=path.resolve(__dirname,backendPath);
const config=getDefaultConfig(__dirname);
config.watchFolders=[backend];
// Both folders execute inside the frontend app. Resolve React/native dependencies
// from this app, avoiding a second React instance from the backend checkout.
config.resolver.disableHierarchicalLookup=true;
config.resolver.nodeModulesPaths=[path.join(__dirname,'node_modules')];
config.resolver.resolveRequest=(context,name,platform)=>{
  const target=name==='@relight/mobile'?path.join(backend,'src/integration/mobile.ts'):name;
  return context.resolveRequest(context,target,platform);
};
module.exports=config;
