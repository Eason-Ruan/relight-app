/* Worklets 0.13 bundle mode creates modules after Metro's file-map crawl.
 * Adapted from Software Mansion's documented Metro patch, scoped to this demo:
 * https://docs.swmansion.com/react-native-worklets/docs/bundleMode/setup/
 * https://github.com/software-mansion/react-native-reanimated/tree/main/packages/react-native-worklets/bundleMode/patches
 * Patch the loaded class only; never modify installed dependency files. */
const path=require('node:path');
const fs=require('node:fs/promises');
const crypto=require('node:crypto');
module.exports=function withDemoWorkletMetro(){
  const expoRoot=path.dirname(require.resolve('expo/metro-config'));
  const metroRoot=path.dirname(require.resolve('metro/package.json',{paths:[expoRoot]}));
  const module=require(path.join(metroRoot,'src/node-haste/DependencyGraph.js'));
  const DependencyGraph=module.default??module;
  const marker=Symbol.for('relight.demo.workletMetro');
  if(DependencyGraph.prototype[marker])return;
  const getSha=DependencyGraph.prototype.getOrComputeSha1;
  DependencyGraph.prototype.getOrComputeSha1=async function(file){
    if(file.includes(path.join('react-native-worklets','.worklets')+path.sep)){
      const content=await fs.readFile(file);
      return {sha1:crypto.createHash('sha1').update(content).digest('hex'),content};
    }
    return getSha.call(this,file);
  };
  DependencyGraph.prototype[marker]=true;
};
