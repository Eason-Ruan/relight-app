// Isolated synthetic E2E: ephemeral loopback port, temporary data, generated RSA identities.
// Never reads or changes the deployed API's data or authentication settings.
const assert=require('node:assert/strict');
const {mkdtempSync,rmSync}=require('node:fs');
const {tmpdir}=require('node:os');
const {join,resolve}=require('node:path');
const {generateKeyPairSync,sign,createHash}=require('node:crypto');
const {once}=require('node:events');
const compiled=resolve(process.argv[2]||'artifacts/server');
const {CloudService}=require(join(compiled,'server/CloudService.js'));
const {createCloudServer}=require(join(compiled,'server/http.js'));
const {appleVerifier}=require(join(compiled,'server/AppleIdentity.js'));
const {backupCloudData,verifyCloudBackup,restoreCloudBackup}=require(join(compiled,'server/maintenance.js'));
(async()=>{
 const dir=mkdtempSync(join(tmpdir(),'relight-e2e-')),data=join(dir,'data');
 const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
 const jwk={...publicKey.export({format:'jwk'}),kid:'ephemeral',alg:'RS256',use:'sig'};
 const service=new CloudService({databasePath:join(data,'cloud.sqlite'),objectsPath:join(data,'objects'),verifyApple:appleVerifier('test.relight',{keys:async()=>[jwk]})});
 const server=createCloudServer(service);server.listen(0,'127.0.0.1');await once(server,'listening');
 const url='http://127.0.0.1:'+server.address().port;
 async function request(path,method='GET',body,token){
  const r=await fetch(url+path,{method,headers:{...(token?{Authorization:'Bearer '+token}:{}),...(body!==undefined?{'Content-Type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'}:{})},body:body===undefined?undefined:Buffer.isBuffer(body)?body:JSON.stringify(body)});
  return {status:r.status,body:await r.json()};
 }
 async function login(sub){
  const c=(await request('/v1/auth/challenge','POST')).body,now=Math.floor(Date.now()/1000);
  const h=Buffer.from(JSON.stringify({alg:'RS256',kid:'ephemeral'})).toString('base64url');
  const p=Buffer.from(JSON.stringify({iss:'https://appleid.apple.com',aud:'test.relight',sub,nonce:c.nonce,iat:now,exp:now+300})).toString('base64url');
  const identityToken=h+'.'+p+'.'+sign('RSA-SHA256',Buffer.from(h+'.'+p),privateKey).toString('base64url');
  const r=await request('/v1/auth/apple','POST',{challengeId:c.challengeId,identityToken});assert.equal(r.status,200);return r.body;
 }
 let closed=false;
 try{
  assert.equal((await request('/v1/projects')).status,401);
  const a=await login('synthetic-a'),b=await login('synthetic-b');
  const bytes=Buffer.from('synthetic image file for transport testing');
  const asset={assetId:'photo-a',workspaceId:a.workspaceId,kind:'image',contentType:'image/jpeg',byteSize:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
  assert.equal((await request('/v1/assets','POST',asset,a.token)).status,201);
  assert.equal((await request('/v1/assets/photo-a/content','PUT',bytes,a.token)).status,200);
  const library={schemaVersion:1,workspaceId:a.workspaceId,favorites:['soft'],photoGroups:[],presets:[]};
  const libraryReceipt=await request('/v1/library','POST',library,a.token);assert.equal(libraryReceipt.status,201);
  assert.deepEqual((await request('/v1/library','POST',library,a.token)).body,libraryReceipt.body);
  assert.equal((await request('/v1/library/'+libraryReceipt.body.backupId,'GET',undefined,b.token)).status,404);
  const now=new Date().toISOString(),project={projectId:'project-a',workspaceId:a.workspaceId,name:'Synthetic E2E',syncMode:'cloud',headRevisionId:'revision-a',sourceAssetId:asset.assetId,createdAt:now,updatedAt:now};
  const light={lightId:'light-a',space:'imageUV',pose:{u:.5,v:.5,zPreview:1,orientationQuat:[0,0,0,1]},colorMode:'rgb',colorInputRGB:[1,1,1],colorLinearRGB:[1,1,1],colorTransformVersion:'srgb-ui-to-linear-v1',intensityScale:.5,photoAppearance:{kind:'area',areaSize:.8,softness:.65}};
  const revision={revisionId:'revision-a',projectId:project.projectId,schemaVersion:1,createdAt:now,lights:[light]};
  const mutation={opId:'op-a',projectId:project.projectId,targetRevisionId:'revision-a',baseRemoteVersion:null,kind:'upsert',document:{project,revisions:[revision],maps:[],presets:[],assets:[asset]}};
  const receipt=await request('/v1/sync/operations','POST',mutation,a.token);assert.equal(receipt.status,200);assert.equal(receipt.body.status,'acknowledged');
  assert.deepEqual((await request('/v1/sync/operations','POST',mutation,a.token)).body,receipt.body);
  assert.equal((await request('/v1/sync/operations','POST',{...mutation,opId:'stale-op'},a.token)).body.status,'conflict');
  assert.equal((await request('/v1/projects/project-a','GET',undefined,b.token)).status,404);
  const remote=await request('/v1/projects/project-a','GET',undefined,a.token);assert.deepEqual(remote.body.document.revisions[0].lights[0].photoAppearance,light.photoAppearance);
  const downloaded=await fetch(url+'/v1/assets/photo-a/content',{headers:{Authorization:'Bearer '+a.token}});
  assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()),bytes);
  await request('/v1/session','DELETE',undefined,a.token);assert.equal((await request('/v1/me','GET',undefined,a.token)).status,401);
  server.closeAllConnections();await new Promise(r=>server.close(r));service.db.close();closed=true;
  const snapshot=join(dir,'backup'),restored=join(dir,'restored');
  await backupCloudData(data,snapshot,true);verifyCloudBackup(snapshot);restoreCloudBackup(snapshot,restored,true);
  const reopened=new CloudService({databasePath:join(restored,'cloud.sqlite'),objectsPath:join(restored,'objects'),verifyApple:async()=>{throw Error('unused');}});
  try{assert.equal(reopened.db.raw.prepare('SELECT count(*) n FROM project_versions').get().n,1);assert.equal(reopened.inspectAsset({user:{userId:a.user.userId},workspaceId:a.workspaceId},asset.assetId).metadata.sha256,asset.sha256);}finally{reopened.db.close();}
  console.log('PASS synthetic E2E: RSA JWT validation, auth isolation, asset upload/download, photo parameters, idempotency/conflict, logout, backup/restore/reopen.');
 }finally{if(!closed){server.closeAllConnections();await new Promise(r=>server.close(r));service.db.close();}rmSync(dir,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
