/** Repeatable Windows/macOS handoff checks using installed, lockfile-pinned dependencies. */
import {spawn} from 'node:child_process';
import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';
import {resolve, join, dirname} from 'node:path';
import {mkdirSync, readFileSync, writeFileSync, createWriteStream} from 'node:fs';
import {finished} from 'node:stream/promises';

const root = fileURLToPath(new URL('..', import.meta.url)), require = createRequire(import.meta.url);
function packageBin(name, executable) {
  const packageFile = require.resolve(name + '/package.json');
  const manifest = JSON.parse(readFileSync(packageFile, 'utf8'));
  const target = typeof manifest.bin === 'string' ? manifest.bin : manifest.bin?.[executable];
  if (!target) throw new Error('Missing declared command: ' + name + '/' + executable);
  return resolve(dirname(packageFile), target);
}
const args = process.argv.slice(2);
if (args.some(arg => arg !== '--ios-export') || new Set(args).size !== args.length) {
  console.error('Usage: pnpm check:handoff [--ios-export]'); process.exit(2);
}
const expectedNode = readFileSync(join(root, '.node-version'), 'utf8').trim();
if (process.versions.node !== expectedNode) {
  console.error('Use the Node version in .node-version: ' + expectedNode + ' (current ' + process.versions.node + ').'); process.exit(2);
}
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid;
const output = join(root, 'artifacts', 'verification', runId); mkdirSync(output, {recursive: true});
const steps = [
  ['typecheck', [packageBin('typescript', 'tsc'), '--noEmit']],
  ['architecture', ['tools/check_architecture.mjs']],
  ['server-build', [packageBin('typescript', 'tsc'), '-p', 'server/tsconfig.json']],
  ['tests', [packageBin('vitest', 'vitest'), 'run']],
  ['database-design', ['tools/test_business_schema.mjs']],
  ['compiled-server-smoke', ['tools/smoke_cloud.mjs']],
  ['isolated-cloud-e2e', ['tools/smoke_ecs.cjs']],
];
if (args.includes('--ios-export')) steps.push(['ios-javascript-export', [packageBin('expo', 'expo'), 'export', '--platform', 'ios', '--output-dir', 'artifacts/handoff-ios-js']]);
const report = {formatVersion: 1, startedAt: new Date().toISOString(), node: process.versions.node,
  platform: process.platform, status: 'running', checks: [],
  notVerified: ['Apple real login and Keychain', 'Mac Pods/Swift/Xcode build', 'iPhone AR and cross-device native map import',
    'Live ECS/HTTPS status (validated separately; see deployment handoff)', 'Real spatial translation algorithm']};
const reportPath = join(output, 'report.json');
function save() { writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n'); }
save();
for (const [name, command] of steps) {
  console.info('\nChecking ' + name + '...');
  const logPath = join(output, name + '.log'), log = createWriteStream(logPath);
  const started = Date.now();
  const child = spawn(process.execPath, command, {cwd: root, windowsHide: true, env: process.env, stdio: ['ignore', 'pipe', 'pipe']});
  child.stdout.on('data', bytes => {process.stdout.write(bytes); log.write(bytes);});
  child.stderr.on('data', bytes => {process.stderr.write(bytes); log.write(bytes);});
  const result = await new Promise(resolve => {
    child.once('error', () => resolve({exitCode: null, signal: 'spawn-error'}));
    child.once('close', (exitCode, signal) => resolve({exitCode, signal}));
  });
  log.end(); await finished(log);
  report.checks.push({name, ...result, durationMs: Date.now() - started, log: resolve(logPath)}); save();
  if (result.exitCode !== 0) { report.status = 'failed'; process.exitCode = 1; break; }
}
if (report.status === 'running') report.status = 'passed';
report.completedAt = new Date().toISOString(); save();
console.info('\nHandoff status: ' + report.status + '\nReport: ' + reportPath);
