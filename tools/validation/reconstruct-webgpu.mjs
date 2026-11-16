// Independent GPU checks for the reconstruction postprocess/render path.
// Start this server, then open its URL in a WebGPU-enabled Chromium browser.
// The visible JSON result is suitable for saving alongside device acceptance.
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import http from 'node:http';
import crypto from 'node:crypto';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
const require=createRequire(import.meta.url);
const here=path.dirname(fileURLToPath(import.meta.url)),repo=path.resolve(here,'../..');
const output=path.resolve(process.argv[2]??path.join(repo,'output/playwright/reconstruct'));
const port=Number(process.argv[3]??5189);
const scratch=await fs.mkdtemp(path.join(os.tmpdir(),'reconstruct-webgpu-'));
await fs.mkdir(output,{recursive:true});
const peer=path.dirname(require.resolve('react-native-worklets/package.json'));
const babel=require(require.resolve('@babel/core',{paths:[peer]}));
const ts=require.resolve('@babel/preset-typescript',{paths:[peer]});
const typegpu=fileURLToPath(import.meta.resolve('typegpu'));
const hashes={};
for(const name of ['reconstructShaders','reconstructRange']){
  const source=path.join(repo,'modules/spatial-relight/src/depthart',name+'.ts');
  const bytes=await fs.readFile(source);
  hashes[name+'.ts']=crypto.createHash('sha256').update(bytes).digest('hex');
  const transformed=babel.transformSync(bytes.toString(),{filename:source,presets:[[ts,{allowDeclareFields:true}]],plugins:[require.resolve('unplugin-typegpu/babel')],configFile:false});
  await fs.writeFile(path.join(scratch,name+'.mjs'),transformed.code.replaceAll("from 'typegpu'",`from '${typegpu}'`));
}
const {tgpu,d}=await import('typegpu');
const shaders=await import(pathToFileURL(path.join(scratch,'reconstructShaders.mjs')));
const range=await import(pathToFileURL(path.join(scratch,'reconstructRange.mjs')));
const codes={};
for(const [name,shader] of Object.entries({...range.reconstructRangeKernels,stabilizeRangeKernel:shaders.stabilizeRangeKernel,depthPrepareKernel:shaders.depthPrepareKernel,surfaceKernel:shaders.surfaceKernel,relightFragment:shaders.relightFragment}))codes[name]=tgpu.resolve([shader]);
codes.schema={relight:d.sizeOf(shaders.RelightParams),lights:d.sizeOf(shaders.LightParams)};
const fixture=await fs.readFile(process.argv[4]??path.join(here,'reconstruct-webgpu.html.fixture'));
await fs.writeFile(path.join(output,'source-hashes.json'),JSON.stringify(hashes,null,2));
await fs.writeFile(path.join(output,'shaders.json'),JSON.stringify(codes,null,2));
const server=http.createServer(async(req,res)=>{
  if(req.url?.startsWith('/input/')&&process.argv[5]){res.end(await fs.readFile(path.join(process.argv[5],path.basename(req.url))));return;}
  if(req.url==='/shaders.json'){res.setHeader('content-type','application/json');res.end(JSON.stringify(codes));return;}
  if(req.url?.startsWith('/blob/')&&req.method==='POST'){
    const chunks=[];for await(const part of req)chunks.push(part);
    await fs.writeFile(path.join(output,path.basename(req.url)),Buffer.concat(chunks));res.end('saved');return;
  }
  if(req.url==='/result'&&req.method==='POST'){
    const chunks=[];for await(const part of req)chunks.push(part);
    await fs.writeFile(path.join(output,'gpu-result.json'),Buffer.concat(chunks));res.end('saved');return;
  }
  res.setHeader('content-type','text/html');res.end(fixture);
});
server.listen(port,'127.0.0.1',()=>console.log(JSON.stringify({url:`http://127.0.0.1:${port}`,output,shaders:Object.keys(codes).length-1})));
