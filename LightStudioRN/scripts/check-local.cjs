const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const frontend = path.resolve(__dirname, '..');
const backend = path.resolve(frontend, require('../relight.config.json').backendPath);
const packageJson = require('../package.json');
const typescript = require('../tsconfig.json');
const metro = require('../metro.config');

assert.equal(
  path.resolve(frontend, packageJson.expo.autolinking.nativeModulesDir),
  path.join(backend, 'modules'),
);
for (const entry of ['mobile', 'cloud']) {
  const expected = path.join(backend, 'src/integration', entry + '.ts');
  assert(fs.existsSync(expected), '缺少后端入口 ' + expected);
  assert.equal(
    path.resolve(frontend, typescript.compilerOptions.paths['@relight/' + entry][0]),
    expected,
  );
  assert.equal(
    metro.resolver.resolveRequest(
      {resolveRequest: (_context, name) => name},
      '@relight/' + entry,
      'ios',
    ),
    expected,
  );
}
assert(metro.watchFolders.includes(backend), 'Metro 必须监听后端源码目录');
assert.equal(metro.resolver.disableHierarchicalLookup, true);
assert.deepEqual(metro.resolver.nodeModulesPaths, [path.join(frontend, 'node_modules')]);

const source = fs.readFileSync(path.join(backend, 'src/integration/mobile.ts'), 'utf8');
assert(!/applicationServices|AccountService|from.*server/.test(source));
console.log('接入检查通过，TypeScript、Metro 与原生模块指向同一后端。');
const model = path.join(backend, 'modules/spatial-relight/ios/Resources/Models/DA3Small.mlpackage');
console.log(fs.existsSync(model)
  ? '模型目录已存在，完整性通过后端 pnpm models:fetch 校验。'
  : 'Mac 联调需在后端运行 pnpm models:fetch 准备模型。');
