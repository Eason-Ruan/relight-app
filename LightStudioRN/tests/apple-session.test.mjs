import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {generateKeyPairSync,sign} from 'node:crypto';
import {createAppleSession} from '../src/studio/apple-session.ts';
const require=createRequire(import.meta.url);
const backend=resolve(process.env.RELIGHT_BACKEND_ROOT || require('../relight.config.json').backendPath);
const {CloudService}=require(join(backend,'artifacts/server/server/CloudService.js'));
const {createCloudServer}=require(join(backend,'artifacts/server/server/http.js'));
const {appleVerifier}=require(join(backend,'artifacts/server/server/AppleIdentity.js'));
const {privateKey,publicKey}=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...publicKey.export({format:'jwk'}),kid:'test',alg:'RS256',use:'sig'};
const audience='com.zhangyankai.lightstudio.rn';
function token(nonce,overrides={}) {
 const seconds=Math.floor(Date.now()/1000);
 const body=[{alg:'RS256',kid:'test'},{iss:'https://appleid.apple.com',aud:audience,nonce,sub:'test-apple-user',iat:seconds,exp:seconds+300,...overrides}]
 .map(v=>Buffer.from(JSON.stringify(v)).toString('base64url')).join('.');
 return body+'.'+sign('RSA-SHA256',Buffer.from(body),privateKey).toString('base64url');
}
async function setup(t,overrides={}) {
 const root=mkdtempSync(join(tmpdir(),'apple-handoff-'));
 const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),verifyApple:appleVerifier(audience,{keys:async()=>[key]})});
 const server=createCloudServer(service);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));service.db.close();rmSync(root,{recursive:true,force:true});});
 let saved=null;
 const vault={read:async()=>saved,write:async v=>{saved=v;},clear:async()=>{saved=null;}};
 const deps={url:'http://127.0.0.1:'+server.address().port,allowLocalHttp:true,vault,identity:async(nonce,state)=>({identityToken:token(nonce,overrides),state})};
 return {service,deps,vault,get saved(){return saved;},client:createAppleSession(deps)};
}
test('real HTTP + SQLite + RSA verifier: login, restart restore, revoke',async t=>{
 const s=await setup(t); const user=await s.client.signIn();
 assert.equal(user.workspaceId,'account-'+user.user.userId);
 assert.equal('token' in user,false);
 assert.equal(s.service.db.raw.prepare('SELECT count(*) AS n FROM users').get().n,1);
 const credential=JSON.parse(s.saved);
 assert.deepEqual(await createAppleSession(s.deps).restore(),user);
 await s.client.signOut();assert.equal(s.saved,null);
 for(let i=0;i<100&&s.service.db.raw.prepare('SELECT count(*) AS n FROM sessions').get().n;i++)await new Promise(r=>setTimeout(r,10));
 const response=await fetch(s.deps.url+'/v1/me',{headers:{Authorization:'Bearer '+credential.token}});
 assert.equal(response.status,401);
});
for(const [name,overrides] of [['wrong audience',{aud:'other-app'}],['wrong nonce',{nonce:'wrong'}],['expired token',{exp:1}]]){
 test('reject '+name+' without saving credentials',async t=>{
  const s=await setup(t,overrides);await assert.rejects(s.client.signIn(),{code:'UNAUTHENTICATED'});assert.equal(s.saved,null);
 });
}
test('reject state mismatch before exchange',async t=>{
 const s=await setup(t);const c=createAppleSession({...s.deps,identity:async nonce=>({identityToken:token(nonce),state:'wrong'})});
 await assert.rejects(c.signIn(),{code:'PROTOCOL'});assert.equal(s.saved,null);
});
test('restore revoked session clears secure credential',async t=>{
 const s=await setup(t);await s.client.signIn();s.service.db.raw.exec('DELETE FROM sessions');
 assert.equal(await createAppleSession(s.deps).restore(),null);assert.equal(s.saved,null);
});
test('temporary network failure preserves secure credential without claiming signed in',async t=>{
 const s=await setup(t);await s.client.signIn();const before=s.saved;
 await assert.rejects(createAppleSession({...s.deps,http:async()=>{throw Error('offline');}}).restore(),{code:'NETWORK'});
 assert.equal(s.saved,before);
});
test('cancel during Apple authorization does not install late credentials',async t=>{
 const s=await setup(t);let release;const gate=new Promise(r=>{release=r;});let started;
 const entered=new Promise(r=>{started=r;});
 const c=createAppleSession({...s.deps,identity:async(nonce,state)=>{started();await gate;return {identityToken:token(nonce),state};}});
 const result=c.signIn();await entered;await c.signOut();release();
 await assert.rejects(result,{code:'CANCELLED'});assert.equal(s.saved,null);
});
test('separate Apple identities receive different workspaces',async t=>{
 const s=await setup(t);const a=await s.client.signIn();
 const b=await createAppleSession({...s.deps,identity:async(nonce,state)=>({identityToken:token(nonce,{sub:'second-user'}),state})}).signIn();
 assert.notEqual(a.workspaceId,b.workspaceId);
});
test('secure storage failure does not report login success',async t=>{
 const s=await setup(t);const c=createAppleSession({...s.deps,vault:{...s.vault,write:async()=>{throw Error('keychain unavailable');}}});
 await assert.rejects(c.signIn(),/keychain unavailable/);assert.equal(s.saved,null);
});
