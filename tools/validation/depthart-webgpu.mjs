// Independent WebGPU oracle server. Both inference trees run with the same
// published TypeGPU dependency, weights and exact, uncompressed pixel input.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../..');
const require = createRequire(import.meta.url);
const args = process.argv.slice(2);
const source = args[0];
if (!source) throw new Error('Usage: node tools/validation/depthart-webgpu.mjs UPSTREAM_INFERENCE_DIR [OUTPUT_DIR] [PORT]');
const output = path.resolve(args[1] ?? path.join(repo, 'output/playwright/depthart'));
const port = Number(args[2] ?? 5187);
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'depthart-oracle-'));
await fs.mkdir(output, { recursive: true });
await fs.copyFile(path.join(repo,'assets/depthart/manifest.json'),path.join(output,'weight-manifest.json'));
await fs.cp(path.resolve(source), path.join(scratch, 'upstream'), { recursive: true });
await fs.cp(path.join(repo, 'modules/spatial-relight/src/depthart/inference'), path.join(scratch, 'native'), { recursive: true });
await fs.copyFile(path.join(repo,'modules/spatial-relight/src/depthart/runtimeCompatibility.ts'),path.join(scratch,'compatibility.ts'));
const sourceHashes = {};
async function hashTree(directory, prefix) {
  for (const item of await fs.readdir(directory, {withFileTypes:true})) {
    const file = path.join(directory,item.name), key = `${prefix}/${item.name}`;
    if (item.isDirectory()) await hashTree(file,key);
    else sourceHashes[key] = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
  }
}
await hashTree(path.join(scratch,'upstream'),'upstream');
await hashTree(path.join(scratch,'native'),'native');
sourceHashes['compatibility.ts'] = crypto.createHash('sha256').update(await fs.readFile(path.join(scratch,'compatibility.ts'))).digest('hex');
await fs.writeFile(path.join(output,'source-hashes.json'),JSON.stringify(sourceHashes,null,2));
await fs.copyFile(path.join(here, 'depthart-webgpu.ts.fixture'), path.join(scratch, 'main.ts'));
await fs.writeFile(path.join(scratch, 'index.html'), '<!doctype html><title>Independent DepthART WebGPU oracle</title><h1>Independent DepthART WebGPU oracle</h1><button id="upstream-small">Upstream Small</button> <button id="upstream-base">Upstream Base</button> <button id="upstream-large">Upstream Large</button> <button id="native-large">Transplanted Large</button> <button id="native-small">Transplanted Small</button> <button id="native-base">Transplanted Base</button> <button id="preprocess">Preprocess checks</button><pre id="status">Loading</pre><canvas width="448" height="448"></canvas><script type="module" src="/main.ts"></script>');
const { createServer } = await import(require.resolve('vite', { paths: [path.dirname(require.resolve('vitest/package.json'))] }));
const { default: typegpu } = await import('unplugin-typegpu/vite');
const server = await createServer({
  configFile: false,
  root: scratch,
  resolve: { alias: [{ find: /^typegpu$/, replacement: fileURLToPath(import.meta.resolve('typegpu')) }] },
  plugins: [typegpu({ include: [/\.m?[jt]sx?/] }), {
    name: 'oracle-data', configureServer(vite) {
      vite.middlewares.use(async (req, res, next) => {
        const url = new URL(req.url, 'http://localhost');
        if (url.pathname.startsWith('/weights/')) {
          const name = path.basename(url.pathname);
          const data = await fs.readFile(path.join(repo, 'assets/depthart', name));
          res.setHeader('Content-Type', 'application/octet-stream'); res.end(data); return;
        }
        if (url.pathname.startsWith('/result/') && req.method === 'POST') {
          const chunks = []; for await (const chunk of req) chunks.push(chunk);
          const name = path.basename(url.pathname);
          await fs.writeFile(path.join(output, name), Buffer.concat(chunks));
          res.end('saved'); return;
        }
        next();
      });
    },
  }],
  server: { host: '127.0.0.1', port, strictPort: true, fs: { allow: [scratch, repo] } },
});
await server.listen();
console.log(JSON.stringify({ url: `http://127.0.0.1:${port}`, scratch, output }));
