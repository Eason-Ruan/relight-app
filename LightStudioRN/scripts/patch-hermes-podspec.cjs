const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
if (process.platform !== 'darwin' || !/[^\x00-\x7F]/.test(root)) {
  process.exit(0);
}

const reactNativeRoot = path.dirname(require.resolve('react-native/package.json'));
const version = require(path.join(reactNativeRoot, 'package.json')).version;
if (version !== '0.88.1') {
  throw new Error(`Review Hermes UTF-8 patch for React Native ${version}`);
}

const podspec = path.join(reactNativeRoot, 'sdks/hermes-engine/hermes-engine.podspec');
const original = ']).strip\n';
const replacement = ']).strip.force_encoding(Encoding::UTF_8)\n';
const source = fs.readFileSync(podspec, 'utf8');
const count = (source.match(/\]\)\.strip\n/g) || []).length;
const patchedCount = (source.match(/\]\)\.strip\.force_encoding\(Encoding::UTF_8\)\n/g) || []).length;

if (count === 0 && patchedCount === 2) {
  process.exit(0);
}
if (count !== 2 || patchedCount !== 0) {
  throw new Error('Unexpected Hermes podspec layout; review the RN version before patching');
}

fs.writeFileSync(podspec, source.replaceAll(original, replacement));
console.log('Patched Hermes podspec paths for UTF-8 project directory');
