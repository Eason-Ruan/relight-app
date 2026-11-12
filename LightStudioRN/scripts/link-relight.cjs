const fs = require('node:fs');
const path = require('node:path');

const frontend = path.resolve(__dirname, '..');
const configFile = path.join(frontend, 'relight.config.json');
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const backend = path.resolve(frontend, process.argv[2] || config.backendPath || '../relight-app');

for (const relative of [
  'src/integration/mobile.ts',
  'src/integration/cloud.ts',
  'modules/spatial-relight/expo-module.config.json',
]) {
  if (!fs.existsSync(path.join(backend, relative))) {
    throw new Error('找不到后端接入文件 ' + path.join(backend, relative));
  }
}

const packageFile = path.join(frontend, 'package.json');
const packageJson = JSON.parse(fs.readFileSync(packageFile, 'utf8'));
const typescriptFile = path.join(frontend, 'tsconfig.json');
const typescript = JSON.parse(fs.readFileSync(typescriptFile, 'utf8'));
const relativeBackend = path.relative(frontend, backend).split(path.sep).join('/');

packageJson.expo = {
  ...packageJson.expo,
  autolinking: {
    ...packageJson.expo?.autolinking,
    nativeModulesDir: relativeBackend + '/modules',
  },
};
typescript.compilerOptions.paths['@relight/mobile'] = [
  relativeBackend + '/src/integration/mobile.ts',
];
typescript.compilerOptions.paths['@relight/cloud'] = [
  relativeBackend + '/src/integration/cloud.ts',
];

for (const [file, content] of [
  [configFile, {...config, backendPath: relativeBackend}],
  [packageFile, packageJson],
  [typescriptFile, typescript],
]) {
  fs.writeFileSync(file, JSON.stringify(content, null, 2) + '\n');
}
console.log('已关联后端目录 ' + relativeBackend);
