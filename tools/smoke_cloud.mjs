import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve, join, sep} from 'node:path';
import {spawn, spawnSync} from 'node:child_process';
import {createServer} from 'node:net';
import {once} from 'node:events';

const base = resolve(process.env.TEMP ?? tmpdir()), data = mkdtempSync(join(base, 'relight-server-smoke-'));
const probe = createServer(); await new Promise(r => probe.listen(0, '127.0.0.1', r));
const port = probe.address().port; await new Promise(r => probe.close(r));
const env = {...process.env, NODE_ENV: 'test', HOST: '127.0.0.1', PORT: String(port), RELIGHT_SERVER_DATA: data, APPLE_AUDIENCE: ''};
function start() {
  const child = spawn(process.execPath, ['artifacts/server/server/main.js'], {windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env});
  const ended = once(child, 'exit'); let output = '';
  child.stdout.on('data', b => {output += b.toString();}); child.stderr.on('data', b => {output += b.toString();});
  return {child, ended, output: () => output};
}
const first = start(); let second;
try {
  for (let attempt = 0; attempt < 100 && !first.output().includes('listening'); attempt++) {
    if (first.child.exitCode !== null) throw new Error('Server exited: ' + first.output());
    await new Promise(r => setTimeout(r, 50));
  }
  const response = await fetch('http://127.0.0.1:' + port + '/health'), body = await response.json();
  if (!response.ok || body.status !== 'ok') throw new Error('Compiled server health failed.');
  const protectedResponse = await fetch('http://127.0.0.1:' + port + '/v1/projects');
  if (protectedResponse.status !== 401) throw new Error('Authentication guard failed.');
  second = start();
  const timer = setTimeout(() => second.child.kill('SIGTERM'), 5000);
  let exit; try { exit = await second.ended; } finally { clearTimeout(timer); }
  if (exit[0] === 0 || !second.output().includes('Data directory is locked')) throw new Error('Second process did not reject active data lock.');
  const help = spawnSync(process.execPath, ['artifacts/server/server/maintenance-main.js', '--help'], {windowsHide: true, encoding: 'utf8'});
  if (help.status !== 0 || !help.stdout.includes('check-data')) throw new Error('Compiled maintenance help failed.');
  const unsafe = spawnSync(process.execPath, ['artifacts/server/server/maintenance-main.js', 'check-data', '--data', data], {windowsHide: true, encoding: 'utf8'});
  if (unsafe.status !== 1 || !unsafe.stderr.includes('--offline')) throw new Error('Compiled maintenance offline guard failed.');
  console.info('PASS: compiled API health/401, second-process lock, compiled maintenance help/offline guard.');
} finally {
  if (second && second.child.exitCode === null) {second.child.kill('SIGTERM'); await second.ended;}
  if (first.child.exitCode === null) first.child.kill('SIGTERM'); await first.ended;
  // The entire directory belongs to this smoke run. It is never a user data directory.
  if (!resolve(data).startsWith(base + sep)) throw new Error('Unsafe temporary cleanup target.');
  rmSync(data, {recursive: true, force: true});
}
