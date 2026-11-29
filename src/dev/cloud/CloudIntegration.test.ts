import {instantiateLivePlan} from '../../integration/LivePlanService';
import {photoLightsFromSnapshot,photoLightsToSnapshot} from '../../integration/PhotoLighting';
/** Real HTTP, disk SQLite and files. Apple UI/token exchange is the only injected test double. */
import {afterEach,describe,expect,it,vi} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {CloudService} from '../../../server/CloudService';
import {createCloudServer} from '../../../server/http';
import {AccountService,type CredentialVault} from '../../infrastructure/cloud/AccountService';
import {CloudHttpClient} from '../../infrastructure/cloud/CloudHttpClient';
import {CloudSyncService} from '../../infrastructure/cloud/CloudSyncService';
import {CloudCommunityRepository} from '../../infrastructure/cloud/CloudCommunityRepository';
import {LocalStore} from '../../infrastructure/storage/LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from '../../infrastructure/storage/testing';
import {imageSnapshotFixture,presetFixture} from '../business/fixtures';
import type {CloudApi} from '../../features/cloud/models/contracts';
import {BusinessError} from '../../core/models/errors';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
function vault():CredentialVault&{value:string|null}{
  return {value:null,async read(){return this.value;},async write(value){this.value=value;},async clear(){this.value=null;}};
}
function deferred(){let resolve!:()=>void;const promise=new Promise<void>(r=>{resolve=r;});return {promise,resolve};}
// Each ephemeral test server gets independent TCP connections. This prevents a pool
// from reusing a socket after a previous fixture closed/rebound the same local port.
const fixtureFetch:typeof fetch=(input,init)=>{
 const headers=new Headers(init?.headers);headers.set('Connection','close');
 return fetch(input,{...init,headers});
};
async function setup(){
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-cloud-'));
  const server=new CloudService({databasePath:join(root,'cloud.sqlite'),objectsPath:join(root,'objects'),
    verifyApple:async(token,nonce)=>{const [sub,n]=token.split('|');if(n!==nonce)throw new BusinessError('UNAUTHENTICATED','Scripted nonce mismatch.');return {sub};}});
  const http=createCloudServer(server);await new Promise<void>(r=>http.listen(0,'127.0.0.1',r));
  const url='http://127.0.0.1:'+(http.address() as {port:number}).port;
  cleanup.push(async()=>{http.closeAllConnections();await new Promise<void>(r=>http.close(()=>r()));server.db.close();rmSync(root,{recursive:true,force:true});});
  async function device(subject:string,network:typeof fetch=fixtureFetch){
    const path=join(root,nodeId()+'.sqlite'),files=new NodeFiles(join(root,nodeId())),saved=vault();
    let connection=nodeDatabase(path),guest=await LocalStore.open({db:connection.db,files,id:nodeId});
    cleanup.push(async()=>connection.db.close());
    let selected=subject;
    const makeAuth=()=>new AccountService({guest,url,http:network,allowLocalHttp:true,vault:saved,
      apple:{identity:async(nonce,state)=>({identityToken:selected+'|'+nonce,state})}});
    let auth=makeAuth();await auth.restoreSession();await auth.signIn({provider:'apple'});
    const services=()=>{const lease=auth.lease();return new CloudSyncService(auth.store,auth.client(),()=>lease.assertCurrent());};
    async function project(source:Uint8Array|string='synthetic source bytes'){
      const image=join(root,nodeId()+'.jpg');writeFileSync(image,source);
      const {localRelativePath:_,...asset}=await auth.store.assets.importToPersistentStorage(pathToFileURL(image).href,{workspaceId:auth.store.workspace.workspaceId,kind:'image',contentType:'image/jpeg'});
      const p=await auth.store.projects.create({workspaceId:auth.store.workspace.workspaceId,name:'Portrait',sourceAsset:asset,syncMode:'cloud'});
      const revision=await auth.store.projects.commitRevision(p.projectId,null,imageSnapshotFixture());
      return {p,revision,asset};
    }
    return {get auth(){return auth;},saved,files,services,project,get raw(){return connection.raw;},
      async switchTo(sub:string){await auth.signOut();selected=sub;await auth.signIn({provider:'apple'});},
      async reopen(){await connection.db.close();connection=nodeDatabase(path);guest=await LocalStore.open({db:connection.db,files,id:nodeId});auth=makeAuth();await auth.restoreSession();}};
  }
  return {root,server,url,device};
}
function proxy(api:CloudApi,override:Partial<CloudApi>):CloudApi{
  return {identity:()=>api.identity(),upload:(...a)=>api.upload(...a),download:id=>api.download(id),mutate:m=>api.mutate(m),
    getProject:id=>api.getProject(id),listProjects:c=>api.listProjects(c),...override};
}
describe('real cloud API integration; scripted Apple exchange only',()=>{
  it('requires authentication, separates account ownership and revokes signed-out sessions',async()=>{
    const h=await setup(),alice=await h.device('alice'),bob=await h.device('bob'),{p,asset}=await alice.project();
    expect((await fetch(h.url+'/v1/projects')).status).toBe(401);
    await alice.services().synchronize(alice.auth.store.workspace.workspaceId);
    await expect(bob.auth.client().getProject(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(bob.auth.client().download(asset.assetId)).rejects.toMatchObject({code:'NOT_FOUND'});
    const credential=JSON.parse(alice.saved.value!);
    await alice.auth.signOut();
    expect(alice.saved.value).toBeNull();
    await vi.waitFor(async()=>expect((await fetch(h.url+'/v1/me',{headers:{Authorization:'Bearer '+credential.token}})).status).toBe(401));
    expect(alice.auth.store.workspace.accountUserId).toBeUndefined();
  });
  it('uploads real files before project submission, acknowledges each queued version and reopens credentials/workspace',async()=>{
    const h=await setup(),a=await h.device('alice'),{p,revision,asset}=await a.project(),store=a.auth.store;
    const result=await a.services().synchronize(store.workspace.workspaceId);
    expect(result.acknowledgedOpIds).toHaveLength(2);
    const remote=await a.auth.client().getProject(p.projectId);
    expect(remote.document.project.headRevisionId).toBe(revision);
    expect(Buffer.from(await a.auth.client().download(asset.assetId)).toString()).toBe('synthetic source bytes');
    expect((await store.syncQueue.status(p.projectId)).state).toBe('synced');
    await a.reopen();
    expect(a.auth.getSnapshot().state).toBe('signedIn');
    expect((await a.auth.store.projects.get(p.projectId)).headRevisionId).toBe(revision);
    expect(await a.auth.store.syncQueue.listPending(a.auth.store.workspace.workspaceId)).toHaveLength(0);
  });
  it('downloads large assets in verified HTTP ranges',async()=>{
    const h=await setup(),source=Uint8Array.from({length:300_000},(_,index)=>index%251);
    const a=await h.device('range-user'),{asset}=await a.project(source);
    const material=await a.auth.store.uploadMaterial(asset.assetId);
    await a.auth.client().upload(material.metadata,material.bytes);
    const credential=JSON.parse(a.saved.value!);
    const response=await fetch(h.url+'/v1/assets/'+asset.assetId+'/content',{
      headers:{Authorization:'Bearer '+credential.token,Range:'bytes=131072-262143'},
    });
    expect(response.status).toBe(206);
    expect(response.headers.get('content-range')).toBe('bytes 131072-262143/300000');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(source.slice(131072,262144));
    expect(await a.auth.client().download(asset.assetId)).toEqual(source);
  });
  it('keeps offline edits on disk and uploads only after an explicit synchronize call',async()=>{
    let offline=false;
    const network:typeof fetch=(...args)=>offline?Promise.reject(new Error('offline')):fixtureFetch(...args);
    const h=await setup(),a=await h.device('manual-upload',network),{p,revision}=await a.project();
    await expect(a.auth.client().getProject(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    offline=true;
    await a.reopen();
    expect(a.auth.getSnapshot().state).toBe('signedIn');
    expect((await a.auth.store.projects.get(p.projectId)).headRevisionId).toBe(revision);
    expect((await a.auth.store.syncQueue.listPending(a.auth.store.workspace.workspaceId)).length).toBeGreaterThan(0);
    offline=false;
    await a.services().synchronize(a.auth.store.workspace.workspaceId,true);
    expect((await a.auth.client().getProject(p.projectId)).document.project.headRevisionId).toBe(revision);
  });
  it('retries the same opId/body after a server commit whose receipt was lost, including process restart',async()=>{
    const h=await setup(),a=await h.device('alice'),{p}=await a.project(),client=a.auth.client();
    let lost=true;const seen:string[]=[];
    const flaky=proxy(client,{mutate:async m=>{seen.push(JSON.stringify(m));const receipt=await client.mutate(m);if(lost){lost=false;throw new BusinessError('NETWORK_FAILURE','Simulated lost receipt.');}return receipt;}});
    const lease=a.auth.lease(),sync=new CloudSyncService(a.auth.store,flaky,()=>lease.assertCurrent());
    await sync.synchronize(a.auth.store.workspace.workspaceId);
    expect((await a.auth.store.syncQueue.status(p.projectId)).state).toBe('failed');
    await a.reopen();
    const nextClient=a.auth.client(),nextLease=a.auth.lease();
    await new CloudSyncService(a.auth.store,proxy(nextClient,{mutate:m=>{seen.push(JSON.stringify(m));return nextClient.mutate(m);}}),()=>nextLease.assertCurrent())
      .synchronize(a.auth.store.workspace.workspaceId,true);
    expect(seen[0]).toBe(seen[1]);
    expect(h.server.db.raw.prepare('SELECT count(*) n FROM project_versions WHERE project_id=?').get(p.projectId)!.n).toBe(2);
  });
  it('freezes metadata at enqueue time and never confirms a newer local revision using an old receipt',async()=>{
    const h=await setup(),a=await h.device('alice'),{p,revision}=await a.project(),store=a.auth.store;
    const first=await store.syncQueue.claim();expect(first).not.toBeNull();
    expect(first!.request.document.project.headRevisionId).toBeUndefined();
    await store.projects.updateMetadata(p.projectId,{name:'Later name'});
    const newer=await store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(0.9));
    expect(first!.request.document.project.name).toBe('Portrait');
    for(const id of first!.operation.dependsOnAssetIds)await store.assets.upload(id).catch(async()=>{
      const material=await store.uploadMaterial(id);await a.auth.client().upload(material.metadata,material.bytes);
    });
    const receipt=await a.auth.client().mutate(first!.request);
    await store.syncQueue.verifyReceipt(first!.request,receipt);
    const status=await store.syncQueue.status(p.projectId);
    expect(status.localRevisionId).toBe(newer);expect(status.confirmedRevisionId).toBeNull();expect(status.state).toBe('pending');
    await expect(store.syncQueue.verifyReceipt(first!.request,{...receipt,opId:'another-op'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await a.services().synchronize(store.workspace.workspaceId,true);
    expect((await store.syncQueue.status(p.projectId)).confirmedRevisionId).toBe(newer);
    await store.syncQueue.verifyReceipt(first!.request,receipt);
    expect((await store.syncQueue.status(p.projectId)).confirmedRevisionId).toBe(newer);
  });
  it.each(['local','remote'] as const)('detects device conflicts and preserves both histories when choosing %s',async resolution=>{
    const h=await setup(),a=await h.device('same-user'),b=await h.device('same-user'),{p,revision}=await a.project();
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    const bs=b.services();await bs.pull(p.projectId);
    const ar=await a.auth.store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(0.7));
    const br=await b.auth.store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(0.9));
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    const failed=await bs.synchronize(b.auth.store.workspace.workspaceId);
    expect(failed.conflicts).toHaveLength(1);expect((await b.auth.store.projects.get(p.projectId)).headRevisionId).toBe(br);
    await bs.resolve(failed.conflicts[0],resolution);
    expect((await b.auth.store.projects.listRevisions(p.projectId)).items).toHaveLength(3);
    expect((await b.auth.store.projects.get(p.projectId)).headRevisionId).toBe(resolution==='local'?br:ar);
    expect((await b.auth.store.syncQueue.status(p.projectId)).state).toBe('pending');
    await bs.synchronize(b.auth.store.workspace.workspaceId);
    const remote=await b.auth.client().getProject(p.projectId);
    expect(remote.document.revisions).toHaveLength(3);expect(remote.document.project.headRevisionId).toBe(resolution==='local'?br:ar);
  });
  it('rejects changed bodies for the same opId, bad hashes, private fields and missing file dependencies',async()=>{
    const h=await setup(),a=await h.device('alice'),{p,asset}=await a.project(),client=a.auth.client(),store=a.auth.store;
    const operation=(await store.syncQueue.claim())!;
    await expect(client.mutate(operation.request)).rejects.toMatchObject({code:'NOT_FOUND'});
    const metadata={...asset,assetId:nodeId()};await client.request('/v1/assets','POST',metadata);
    await expect(client.request('/v1/assets/'+metadata.assetId+'/content','PUT',new TextEncoder().encode('bad'))).rejects.toBeInstanceOf(BusinessError);
    const material=await store.uploadMaterial(asset.assetId);await client.upload(material.metadata,material.bytes);
    await client.mutate(operation.request);
    await expect(client.mutate({...operation.request,document:{...operation.request.document,project:{...operation.request.document.project,name:'changed'}}})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await expect(client.request('/v1/sync/operations','POST',{...operation.request,opId:nodeId(),privatePath:'file:///private'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    expect((await client.getProject(p.projectId)).document.project.name).toBe('Portrait');
  });
  it('stores community intent only; fetch/import/publish do not apply or change a project',async()=>{
    const h=await setup(),a=await h.device('alice'),b=await h.device('bob'),{p,revision}=await a.project();
    const template=await a.auth.store.presets.importRevision(presetFixture(),{name:'Golden key'});
    const community=new CloudCommunityRepository(a.auth.client(),a.auth.store.presets);
    const id=await community.publish(template.presetRevisionId);
    expect(await community.publish(template.presetRevisionId)).toBe(id);
    const browse=await b.auth.client().browse('Golden');expect(browse.presets).toHaveLength(1);
    const publicTemplate=await b.auth.client().fetchRevision(browse.presets[0].presetRevisionId);
    expect(publicTemplate.presetRevisionId).not.toBe(template.presetRevisionId);
    expect(JSON.stringify(publicTemplate)).not.toMatch(/mapId|file:|token|worldMap/);
    const imported=await new CloudCommunityRepository(b.auth.client(),b.auth.store.presets).import(publicTemplate.presetRevisionId,'Imported');
    expect(imported.presetRevisionId).not.toBe(publicTemplate.presetRevisionId);
    expect((await a.auth.store.projects.get(p.projectId)).headRevisionId).toBe(revision);
  });
  it('blocks late responses and old queues on account switch without mixing guest/account data',async()=>{
    const gate=deferred();let delayed=false;
    const network:typeof fetch=async(input,init)=>{
      const result=await fetch(input,init);
      if(String(input).includes('/sync/operations')&&!delayed){delayed=true;await gate.promise;}
      return result;
    };
    const h=await setup(),a=await h.device('alice',network),{p}=await a.project(),old=a.auth.store,sync=a.services();
    const pending=sync.synchronize(old.workspace.workspaceId);
    await vi.waitFor(()=>expect(delayed).toBe(true));
    await a.switchTo('bob');gate.resolve();
    await expect(pending).rejects.toMatchObject({code:'SESSION_CHANGED'});
    expect(a.auth.store.workspace.workspaceId).not.toBe(old.workspace.workspaceId);
    expect((await a.auth.store.projects.list(a.auth.store.workspace.workspaceId)).projects).toHaveLength(0);
    expect((await old.syncQueue.status(p.projectId)).state).toBe('pending');
    expect((await old.syncQueue.listPending(old.workspace.workspaceId)).length).toBeGreaterThan(0);
  });
  it('keeps localOnly projects out of the server and synchronizes a durable delete tombstone',async()=>{
    const h=await setup(),a=await h.device('alice'),store=a.auth.store;
    const local=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'Local',syncMode:'localOnly'});
    const {p}=await a.project(),sync=a.services();await sync.synchronize(store.workspace.workspaceId);
    await expect(a.auth.client().getProject(local.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    await store.projects.remove(p.projectId);
    await sync.synchronize(store.workspace.workspaceId);
    expect((await a.auth.client().getProject(p.projectId)).document.deletedAt).toBeDefined();
    await expect(store.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
  });
  it('deletes a cloud project despite an unsent edit and a missing local source file',async()=>{
    const h=await setup(),a=await h.device('alice'),store=a.auth.store;
    const {p,asset}=await a.project();
    await a.services().synchronize(store.workspace.workspaceId);
    await store.projects.updateMetadata(p.projectId,{name:'Unsent rename'});
    rmSync(fileURLToPath(await store.assets.resolveLocalUri(asset.assetId)));
    await store.projects.remove(p.projectId);
    const pending=await store.syncQueue.listPending(store.workspace.workspaceId);
    expect(pending.filter(op=>op.projectId===p.projectId).map(op=>op.kind)).toEqual(['delete']);
    const result=await a.services().synchronize(store.workspace.workspaceId,true);
    expect(result.acknowledgedOpIds).toHaveLength(1);
    expect((await a.auth.client().getProject(p.projectId)).document.deletedAt).toBeDefined();
  });
  it('applies a remote project deletion on another device without downloading its assets',async()=>{
    const h=await setup(),a=await h.device('alice'),b=await h.device('alice');
    const {p}=await a.project();
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    await b.services().pull(p.projectId);
    await a.auth.store.projects.remove(p.projectId);
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    await b.services().pull(p.projectId);
    await expect(b.auth.store.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    const fresh=await h.device('alice');
    await fresh.services().pull(p.projectId);
    await expect(fresh.auth.store.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
  });
});

describe('cloud credential and recovery boundaries',()=>{
  it('leaves credentials in secure storage only and invalidates a session rejected by the server',async()=>{
    const h=await setup(),a=await h.device('alice'),credential=JSON.parse(a.saved.value!);
    const session=h.server.db.raw.prepare('SELECT token_hash FROM sessions').get()!;
    expect(session.token_hash).not.toBe(credential.token);
    expect(JSON.stringify(a.auth.getSnapshot())).not.toContain(credential.token);
    h.server.db.raw.exec('DELETE FROM sessions');
    await expect(a.auth.client().identity()).rejects.toMatchObject({code:'SESSION_CHANGED'});
    await vi.waitFor(()=>expect(a.saved.value).toBeNull());
    expect(a.auth.getSnapshot().state).toBe('signedOut');
  });
  it('restores a valid secure identity offline and keeps the same account workspace',async()=>{
    let offline=false;
    const network:typeof fetch=(...args)=>offline?Promise.reject(new Error('offline')):fetch(...args);
    const h=await setup(),a=await h.device('alice',network),id=a.auth.store.workspace.workspaceId;
    offline=true;await a.reopen();
    expect(a.auth.getSnapshot().state).toBe('signedIn');expect(a.auth.store.workspace.workspaceId).toBe(id);
  });
  it('opens the cached account workspace without waiting for a stalled identity request',async()=>{
    let stalled=false;
    const gate=deferred();
    const network:typeof fetch=async(...args)=>{
      if(stalled&&String(args[0]).endsWith('/v1/me')){await gate.promise;throw new Error('offline');}
      return fixtureFetch(...args);
    };
    const h=await setup(),a=await h.device('slow-network',network),{p}=await a.project();
    stalled=true;
    await Promise.race([a.reopen(),new Promise<never>((_,reject)=>setTimeout(()=>reject(new Error('restore waited for network')),1500))]);
    expect(a.auth.getSnapshot().state).toBe('signedIn');
    expect((await a.auth.store.projects.get(p.projectId)).projectId).toBe(p.projectId);
    gate.resolve();
  });
  it('keeps an expired cached identity usable offline, then revokes it when the server rejects the session',async()=>{
    let offline=false;
    const network:typeof fetch=(...args)=>offline?Promise.reject(new Error('offline')):fixtureFetch(...args);
    const h=await setup(),a=await h.device('expired-offline',network),{p}=await a.project();
    a.saved.value=JSON.stringify({...JSON.parse(a.saved.value!),expiresAt:new Date(Date.now()-1000).toISOString()});
    h.server.db.raw.prepare('UPDATE sessions SET expires_at=?').run(Date.now()-1000);
    offline=true;await a.reopen();
    expect(a.auth.getSnapshot().state).toBe('signedIn');
    expect((await a.auth.store.projects.get(p.projectId)).projectId).toBe(p.projectId);
    offline=false;await expect(a.auth.client().identity()).rejects.toMatchObject({code:'SESSION_CHANGED'});
    await vi.waitFor(()=>expect(a.auth.getSnapshot().state).toBe('signedOut'));
  });
  it('rejects replayed login challenges',async()=>{
    const h=await setup(),publicClient=new CloudHttpClient(h.url,undefined,fetch,true);
    const c=await publicClient.challenge();await publicClient.signIn(c.challengeId,'alice|'+c.nonce);
    await expect(publicClient.signIn(c.challengeId,'alice|'+c.nonce)).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  });
  it('reuses completed download files after interruption before local metadata commit',async()=>{
    const h=await setup(),a=await h.device('same'),b=await h.device('same'),{p}=await a.project();
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    const remote=await b.auth.client().getProject(p.projectId);
    // Simulates process interruption after durable file write but before the SQL transaction.
    await b.auth.store.receiveCloudAssets(remote,id=>b.auth.client().download(id));
    await b.services().pull(p.projectId);
    expect((await b.auth.store.projects.get(p.projectId)).headRevisionId).toBe(remote.document.project.headRevisionId);
  });
  it('rolls back conflict resolution if local editing advances while the remote project is being fetched',async()=>{
    const h=await setup(),a=await h.device('same'),b=await h.device('same'),{p,revision}=await a.project();
    await a.services().synchronize(a.auth.store.workspace.workspaceId);await b.services().pull(p.projectId);
    await a.auth.store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(0.7));
    const br=await b.auth.store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(0.8));
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    const conflict=(await b.services().synchronize(b.auth.store.workspace.workspaceId)).conflicts[0];
    const client=b.auth.client(),lease=b.auth.lease();let newer='';
    const racing=proxy(client,{getProject:async id=>{
      newer=await b.auth.store.projects.commitRevision(p.projectId,br,imageSnapshotFixture(0.9));return client.getProject(id);
    }});
    await expect(new CloudSyncService(b.auth.store,racing,()=>lease.assertCurrent()).resolve(conflict,'remote')).rejects.toMatchObject({code:'HEAD_CONFLICT'});
    expect((await b.auth.store.projects.get(p.projectId)).headRevisionId).toBe(newer);
    expect((await b.auth.store.syncQueue.listPending(b.auth.store.workspace.workspaceId)).filter(o=>o.state==='conflict')).toHaveLength(1);
  });
});

describe('credential corruption and late login',()=>{
  it('clears malformed secure credentials without merging account records into guest data',async()=>{
    const h=await setup(),a=await h.device('alice'),{p}=await a.project();
    a.saved.value='{malformed';await a.reopen();
    expect(a.saved.value).toBeNull();expect(a.auth.getSnapshot().state).toBe('signedOut');
    await expect(a.auth.store.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(a.raw.prepare('SELECT count(*) n FROM projects WHERE project_id=?').get(p.projectId)!.n).toBe(1);
  });
  it('does not restore a late login after the user has signed out',async()=>{
    const gate=deferred();let block=false,reached=false;
    const network:typeof fetch=async(input,init)=>{
      const response=await fetch(input,init);
      if(block&&String(input).includes('/auth/apple')){reached=true;await gate.promise;}return response;
    };
    const h=await setup(),a=await h.device('alice',network);block=true;
    const login=a.auth.signIn({provider:'apple'});await vi.waitFor(()=>expect(reached).toBe(true));
    const logout=a.auth.signOut();gate.resolve();
    await expect(login).rejects.toMatchObject({code:'SESSION_CHANGED'});await logout;
    expect(a.auth.getSnapshot().state).toBe('signedOut');expect(a.saved.value).toBeNull();
  });
});

describe('downloaded bytes cannot bypass metadata integrity',()=>{
  it('does not publish local project or asset metadata after a corrupted download',async()=>{
    const h=await setup(),a=await h.device('same'),b=await h.device('same'),{p}=await a.project();
    await a.services().synchronize(a.auth.store.workspace.workspaceId);
    const client=b.auth.client(),lease=b.auth.lease();
    const broken=proxy(client,{download:async()=>new TextEncoder().encode('corrupted')});
    await expect(new CloudSyncService(b.auth.store,broken,()=>lease.assertCurrent()).pull(p.projectId)).rejects.toMatchObject({code:'ASSET_UNAVAILABLE'});
    await expect(b.auth.store.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(b.raw.prepare('SELECT count(*) n FROM assets WHERE workspace_id=?').get(b.auth.store.workspace.workspaceId)!.n).toBe(0);
  });
});

it('backs up the complete personal library, dedupes uploads, isolates users and restores new copies once',async()=>{
 const h=await setup(),a=await h.device('library-alice'),b=await h.device('library-bob'),store=a.auth.store;
 const group=await store.photoGroups.save('图片布局',[{id:'area-one',kind:'area',u:.2,v:.3,zPreview:1,intensity:.7,rgb:[1,.5,.2],areaSize:.8,softness:.6}]);
 const first=await store.presets.importRevision(presetFixture(),{name:'空间方案'});
 await store.presets.commitRevision(first.presetId,first.presetRevisionId,{schemaVersion:1,lightIntents:first.lightIntents});
 await store.library.setFavorites(['soft',group.id,first.presetId]);
 const snapshot=await store.library.snapshot(),receipt=await a.auth.client().backupLibrary(snapshot);
 expect(await a.auth.client().backupLibrary(snapshot)).toEqual(receipt);
 expect(await a.auth.client().listLibrary()).toHaveLength(1);
 await expect(b.auth.client().readLibrary(receipt.backupId)).rejects.toMatchObject({code:'NOT_FOUND'});
 await expect(a.auth.client().backupLibrary({...snapshot,workspaceId:b.auth.store.workspace.workspaceId})).rejects.toMatchObject({code:'INVALID_INPUT'});
 const second=await h.device('library-alice'),imported=await second.auth.client().readLibrary(receipt.backupId);
 expect(await second.auth.store.library.restore(receipt.backupId,imported)).toEqual({imported:2,alreadyImported:false});
 expect(await second.auth.store.library.restore(receipt.backupId,imported)).toEqual({imported:0,alreadyImported:true});
 const restored=await second.auth.store.library.snapshot();
 expect(restored.photoGroups[0].id).not.toBe(group.id);
 expect(restored.presets[0].revisions).toHaveLength(2);
 expect(restored.favorites).toContain(restored.photoGroups[0].id);
 expect(restored.favorites).toContain(restored.presets[0].presetId);
 expect(restored.favorites).toContain('soft');
 const third=await h.device('library-alice');
 await third.auth.store.library.setFavorites(Array.from({length:1000},(_,i)=>'existing-'+i));
 await expect(third.auth.store.library.restore(receipt.backupId,imported)).rejects.toMatchObject({code:'INVALID_INPUT'});
 expect(await third.auth.store.photoGroups.list()).toHaveLength(0);
 expect((await third.auth.store.library.snapshot()).presets).toHaveLength(0);
 await third.auth.store.library.setFavorites([]);
 expect((await third.auth.store.library.restore(receipt.backupId,imported)).imported).toBe(2);
});
it('pulls cloud library by original IDs without duplicating plans or overwriting local favorites',async()=>{
 const h=await setup(),source=await h.device('library-pull'),other=await h.device('library-pull');
 const lights=[{id:'area-one',kind:'area' as const,u:.2,v:.3,zPreview:1,intensity:.7,rgb:[1,.5,.2] as [number,number,number],areaSize:.8,softness:.6}];
 const first=await source.auth.store.photoGroups.save('第一套',lights);
 const preset=await source.auth.store.presets.importRevision(presetFixture(),{name:'空间方案'});
 await source.auth.store.library.setFavorites(['soft',first.id]);
 const firstBackup=await source.auth.client().backupLibrary(await source.auth.store.library.snapshot());
 const firstSnapshot=await other.auth.client().readLibrary(firstBackup.backupId);
 expect(await other.auth.store.library.mergeCloudBackup(firstBackup.backupId,firstSnapshot,true)).toEqual({imported:2,alreadyImported:false});
 expect(await other.auth.store.library.mergeCloudBackup(firstBackup.backupId,firstSnapshot,true)).toEqual({imported:0,alreadyImported:true});
 expect((await other.auth.store.photoGroups.list()).map(group=>group.id)).toEqual([first.id]);
 expect((await other.auth.store.library.snapshot()).presets[0].presetId).toBe(preset.presetId);
 expect(await other.auth.store.library.favorites()).toEqual(['soft',first.id]);
 // Older builds could mark a backup restored while skipping favorites on a device with local plans.
 other.raw.prepare('DELETE FROM workspace_preferences WHERE workspace_id=?').run(other.auth.store.workspace.workspaceId);
 expect(await other.auth.store.library.mergeCloudBackup(firstBackup.backupId,firstSnapshot,false)).toEqual({imported:0,alreadyImported:true});
 expect(await other.auth.store.library.favorites()).toEqual(['soft',first.id]);
 const second=await source.auth.store.photoGroups.save('第二套',[{...lights[0],id:'area-two'}]);
 await source.auth.store.library.setFavorites(['cool',second.id]);
 const secondBackup=await source.auth.client().backupLibrary(await source.auth.store.library.snapshot());
 await other.auth.store.library.setFavorites(['warm']);
 expect(await other.auth.store.library.mergeCloudBackup(secondBackup.backupId,await other.auth.client().readLibrary(secondBackup.backupId),false)).toEqual({imported:1,alreadyImported:false});
 expect((await other.auth.store.photoGroups.list()).map(group=>group.id).sort()).toEqual([first.id,second.id].sort());
 expect(await other.auth.store.library.favorites()).toEqual(['warm']);
});
it('rejects private/invalid fields in library backups and keeps earlier snapshots',async()=>{
 const h=await setup(),a=await h.device('privacy');
 const snapshot=await a.auth.store.library.snapshot();
 const backup=await a.auth.client().backupLibrary(snapshot);
 await expect(a.auth.client().request('/v1/library','POST',{...snapshot,mapId:'private'})).rejects.toMatchObject({code:'INVALID_INPUT'});
 await expect(a.auth.client().request('/v1/library','POST',{...snapshot,photoGroups:[{id:'g',name:'G',createdAt:new Date().toISOString(),lights:[{id:'l',kind:'area',u:.5,v:.5,zPreview:1,intensity:1,rgb:'invalid'}]}]})).rejects.toMatchObject({code:'INVALID_INPUT'});
 expect(await a.auth.client().readLibrary(backup.backupId)).toEqual(snapshot);
});

it('round trips v2 multi-shape lights and zero-light revisions through durable cloud sync',async()=>{
  const h=await setup(),a=await h.device('alice'),{p,revision}=await a.project();
  const snapshot=photoLightsToSnapshot([
    {id:'point',kind:'point',enabled:true,u:.1,v:.2,zPreview:1,intensity:1,rgb:[.2,.5,.8]},
    {id:'area',kind:'area',enabled:false,u:.5,v:.4,zPreview:1,intensity:2,rgb:[1,1,1],areaWidth:.4,areaHeight:.2,softness:.8,orientationQuat:[0,1,0,0]},
    {id:'spot',kind:'spot',enabled:true,u:.8,v:.6,zPreview:1,intensity:3,rgb:[1,1,1],coneAngleDeg:30,softness:.4,colorTemperatureK:3200},
  ]);
  const head=await a.auth.store.projects.commitRevision(p.projectId,revision,snapshot);
  await a.services().synchronize(a.auth.store.workspace.workspaceId);
  const remote=await a.auth.client().getProject(p.projectId);
  expect(remote.document.revisions.find(r=>r.revisionId===head)).toMatchObject({schemaVersion:2,lights:snapshot.lights});
  const b=await h.device('alice');await b.services().pull(p.projectId);
  expect((await b.auth.store.projects.getRevision(head)).lights).toEqual(snapshot.lights);
  const group=await a.auth.store.photoGroups.save('v2 shapes',photoLightsFromSnapshot(snapshot.lights));
  await a.auth.store.photoGroups.save('Empty plan',[]);
  const library=await a.auth.store.library.snapshot(),receipt=await a.auth.client().backupLibrary(library);
  await b.auth.store.library.restore(receipt.backupId,await b.auth.client().readLibrary(receipt.backupId));
  const restored=await b.auth.store.photoGroups.list();
  expect(restored.find(g=>g.name==='v2 shapes')?.lights).toEqual(group.lights);
  expect(restored.find(g=>g.name==='Empty plan')?.lights).toEqual([]);

  const empty=await a.auth.store.projects.commitRevision(p.projectId,head,photoLightsToSnapshot([]));
  await a.services().synchronize(a.auth.store.workspace.workspaceId);
  const next=await a.auth.client().getProject(p.projectId);
  expect(next.document.revisions.find(r=>r.revisionId===empty)).toMatchObject({schemaVersion:2,lights:[]});
});

it('keeps the newest library snapshots bounded for automatic cloud saves',async()=>{
 const h=await setup(),a=await h.device('automatic-library'),base=await a.auth.store.library.snapshot();
 let oldest='';
 for(let i=0;i<22;i++){
   const receipt=await a.auth.client().backupLibrary({...base,favorites:Array.from({length:i+1},(_,j)=>'template-'+j)});
   if(i===0)oldest=receipt.backupId;
 }
 expect(await a.auth.client().listLibrary()).toHaveLength(20);
 await expect(a.auth.client().readLibrary(oldest)).rejects.toMatchObject({code:'NOT_FOUND'});
});

it('syncs portable cylinder templates, multiple applications and offcanvas aim targets, and restores a library with camera plans and both cylinder revisions',async()=>{
  const h=await setup(),a=await h.device('cylinder-alice'),{p,revision}=await a.project(),store=a.auth.store;
  const cylinderTemplate={version:2 as const,compensationVersion:1 as const,sourceSpace:'imageUV' as const,diameter:.4,height:.8,ambientExposure:.4,
    lights:[{lightId:'key',kind:'point' as const,enabled:true,color:{colorMode:'rgb' as const,colorInputRGB:[1,1,1] as const},intensityScale:1,offset:{x:1,y:0,z:1},orientationQuat:[0,0,0,1] as const,sourceFalloff:.5}]};
  const template=await store.presets.saveFromCylinderTemplate(cylinderTemplate,{name:'Cylinder'});
  const legacy=await store.presets.importRevision({...presetFixture(),schemaVersion:2,lightIntents:[],cylinderTemplate},{name:'Legacy Cylinder'});
  const camera=await store.presets.importRevision({...presetFixture(),schemaVersion:2,lightIntents:presetFixture().lightIntents.map(light=>({
    ...light,kind:'point' as const,enabled:true,cameraPositionM:{x:0,y:0,z:-1},cameraOrientationQuat:[0,0,0,1] as const,ambientExposure:.5,
  }))},{name:'Camera Plan'});
  expect(template.schemaVersion).toBe(3);
  const snapshot={...photoLightsToSnapshot([{id:'left',kind:'point',u:-2,v:3,zPreview:1,intensity:1,rgb:[1,1,1],aimTarget:{x:0,y:1,z:0}},{id:'right',kind:'point',u:2,v:-1,zPreview:1,intensity:1,rgb:[1,1,1]}]),
    templatePlacements:[{presetRevisionId:template.presetRevisionId,cylinder:{space:'imageUV' as const,center:{x:0,y:0,z:0},diameter:.4,height:.8,yaw:0},lightIds:['left'],sourceLightIds:['key']},{presetRevisionId:template.presetRevisionId,cylinder:{space:'imageUV' as const,center:{x:1,y:0,z:0},diameter:.8,height:1.6,yaw:1},lightIds:['right'],sourceLightIds:['key']}]};
  const head=await store.projects.commitRevision(p.projectId,revision,snapshot);
  const ordinary=await a.project('ordinary photo');
  const ordinaryHead=await store.projects.commitRevision(ordinary.p.projectId,ordinary.revision,{...imageSnapshotFixture(),templatePlacements:[]});
  await a.services().synchronize(store.workspace.workspaceId);
  const ordinaryRemote=await a.auth.client().getProject(ordinary.p.projectId);
  expect(ordinaryRemote.document.revisions.find(item=>item.revisionId===ordinaryHead)).not.toHaveProperty('templatePlacements');
  const remote=await a.auth.client().getProject(p.projectId);
  expect(remote.document.presets[0].cylinderTemplate).toEqual(cylinderTemplate);
  expect(remote.document.revisions.find(r=>r.revisionId===head)).toMatchObject({lights:snapshot.lights,templatePlacements:snapshot.templatePlacements});
  const b=await h.device('cylinder-alice');await b.services().pull(p.projectId);
  expect((await b.auth.store.projects.getRevision(head)).templatePlacements).toEqual(snapshot.templatePlacements);
  expect((await b.auth.store.projects.prepareRestore(p.projectId,head)).snapshot.lights).toEqual(snapshot.lights);
  const updated=await store.presets.saveFromCylinderTemplate({...cylinderTemplate,diameter:.7},{
    name:'Cylinder latest',presetId:template.presetId,expectedHead:template.presetRevisionId,
  });
  await store.library.setFavorites([template.presetId]);
  const receipt=await a.auth.client().backupLibrary(await store.library.snapshot());
  const projectFirst=b.auth.store;
  expect(await projectFirst.library.mergeCloudBackup(receipt.backupId,await b.auth.client().readLibrary(receipt.backupId),true)).toMatchObject({imported:3});
  expect(await projectFirst.presets.get(template.presetId)).toMatchObject({name:'Cylinder latest',headPresetRevisionId:updated.presetRevisionId});
  expect(await projectFirst.presets.getRevision(updated.presetRevisionId)).toEqual(updated);

  const legacyClient=await h.device('cylinder-alice',(input,init)=>{
    const headers=new Headers(init?.headers);
    headers.delete('X-Relight-Template-Version');
    return fixtureFetch(input,{...init,headers});
  });
  const legacyApi=legacyClient.auth.client();
  expect((await legacyApi.listProjects()).projects.map(item=>item.document.project.projectId)).toEqual([ordinary.p.projectId]);
  await expect(legacyApi.getProject(p.projectId)).rejects.toMatchObject({code:'INVALID_INPUT'});
  const visibleLibrary=await legacyApi.readLibrary(receipt.backupId);
  expect(visibleLibrary.presets.map(item=>item.presetId)).toEqual([camera.presetId]);
  expect(visibleLibrary.favorites).toEqual([]);
  const legacyReceipt=await legacyApi.backupLibrary({...visibleLibrary,favorites:[camera.presetId]});
  const fullAfterLegacyWrite=await a.auth.client().readLibrary(legacyReceipt.backupId);
  expect(fullAfterLegacyWrite.presets.find(item=>item.presetId===template.presetId)?.headPresetRevisionId).toBe(updated.presetRevisionId);
  expect(fullAfterLegacyWrite.favorites).toEqual([camera.presetId,template.presetId]);
  const fresh=await h.device('cylinder-alice');
  const backup=await fresh.auth.client().readLibrary(receipt.backupId);
  const library=fresh.auth.store.library;
  expect(await library.mergeCloudBackup(receipt.backupId,backup,true)).toMatchObject({imported:3});
  expect(await library.mergeCloudBackup(receipt.backupId,backup,true)).toMatchObject({alreadyImported:true});
  const restored=fresh.auth.store.presets;
  expect(await restored.getRevision(template.presetRevisionId)).toMatchObject({schemaVersion:3,cylinderTemplate});
  expect(await restored.getRevision(legacy.presetRevisionId)).toMatchObject({schemaVersion:2,cylinderTemplate});
  const restoredCamera=await restored.getRevision(camera.presetRevisionId);
  expect(restoredCamera).toEqual(camera);
  expect(instantiateLivePlan(restoredCamera,{positionM:{x:0,y:0,z:0},orientationQuat:[0,0,0,1]},()=> 'new-light').lights).toHaveLength(1);
  const publication=await a.auth.client().publish('Cylinder',template);
  expect(publication).toBeDefined();
  expect((await legacyApi.browse('Cylinder')).presets).toEqual([]);
  expect((await a.auth.client().browse('Cylinder')).presets).toHaveLength(1);
});
