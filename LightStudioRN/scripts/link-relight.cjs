const fs=require('fs'),path=require('path');
const front=path.resolve(__dirname,'..');
const backend=path.resolve(front,process.argv[2]||'../relight-app');
for(const file of ['src/integration/mobile.ts','modules/spatial-relight/expo-module.config.json'])
 if(!fs.existsSync(path.join(backend,file)))throw Error('找不到后端接入文件: '+path.join(backend,file));
const relative=path.relative(front,backend).split(path.sep).join('/');
fs.writeFileSync(path.join(front,'relight.config.json'),JSON.stringify({backendPath:relative},null,2)+'\n');
const pkgFile=path.join(front,'package.json'),pkg=JSON.parse(fs.readFileSync(pkgFile,'utf8'));
pkg.expo={...pkg.expo,autolinking:{...pkg.expo?.autolinking,nativeModulesDir:relative+'/modules'}};
pkg.scripts['link:relight']='node scripts/link-relight.cjs';pkg.scripts['check:local']='node scripts/check-local.cjs';
fs.writeFileSync(pkgFile,JSON.stringify(pkg,null,2)+'\n');
const tsFile=path.join(front,'tsconfig.json'),ts=JSON.parse(fs.readFileSync(tsFile,'utf8'));
ts.compilerOptions.paths['@relight/mobile']=[relative+'/src/integration/mobile.ts'];
fs.writeFileSync(tsFile,JSON.stringify(ts,null,2)+'\n');
console.log('已连接本机后端: '+relative+'；未复制或修改算法。');
