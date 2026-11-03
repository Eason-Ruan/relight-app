import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

function files(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : /\.[jt]sx?$/.test(path) ? [path] : [];
  });
}
let failed = false;
for (const path of files('src')) {
  if (path.includes('.test.')) continue;
  const text = readFileSync(path, 'utf8');
  const model = /[/\\]models?[/\\]/.test(path);
  if (model && /from\s+['"](?:react(?:-native)?|expo(?:-modules-core)?|.*spatial-relight)['"]/.test(text)) {
    process.stderr.write(`${path}: business Model contracts must not depend on UI or native adapters\n`);
    failed = true;
  }
  if (/TypeGPU-relighting|react-native-webgpu|react-native-vision-camera/.test(text)) {
    process.stderr.write(`${path}: unexpected dependency on source monorepo or camera/rendering stack\n`);
    failed = true;
  }
}
if (failed) process.exit(1);
process.stdout.write('Architecture boundaries passed.\n');
