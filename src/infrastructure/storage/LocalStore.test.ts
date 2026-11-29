import { adaptNativeSnapshot } from '../native/NativeSnapshotAdapter';
import { afterEach, describe, expect, it } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, unlinkSync, rmSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { LocalStore } from './LocalStore';
import { NodeFiles, nodeDatabase, nodeId } from './testing';
import { migrate } from './migrations';
import { imageSnapshotFixture, nativeCaptureFixture } from '../../dev/business/fixtures';
import type { PreparedAssetDTO } from '../../features/assets/models/contracts';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const action of cleanup.splice(0).reverse())await action();});
async function setup(){
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-durable-')),dbPath=join(root,'local.sqlite');
  const files=new NodeFiles(join(root,'files'));
  let connection=nodeDatabase(dbPath);
  const store=await LocalStore.open({db:connection.db,files,id:nodeId});
  cleanup.push(async()=>{await connection.db.close();rmSync(root,{recursive:true,force:true});});
  const source=join(root,'photo.jpg');writeFileSync(source,Buffer.from([255,216,0,1,2,255,217]));
  async function imageProject(){
    const imported=await store.assets.importToPersistentStorage(pathToFileURL(source).href,{workspaceId:store.workspace.workspaceId,kind:'image',contentType:'image/jpeg'});
    const {localRelativePath:_,...metadata}=imported;
    const project=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'Portrait',syncMode:'localOnly',sourceAsset:metadata});
    return {project,imported};
  }
  return {root,files,store,source,imageProject,db:connection.db,raw:connection.raw,
    async reopen(){await connection.db.close();connection=nodeDatabase(dbPath);return LocalStore.open({db:connection.db,files,id:nodeId});}};
}
describe('real SQLite and disk-file persistence',()=>{
  it('imports a persistent copy, saves versions, closes and reopens the same database',async()=>{
    const h=await setup(),{project,imported}=await h.imageProject();
    const first=await h.store.projects.commitRevision(project.projectId,null,imageSnapshotFixture());
    const second=await h.store.projects.commitRevision(project.projectId,first,imageSnapshotFixture(0.9));
    unlinkSync(h.source);
    const reopened=await h.reopen();
    expect(reopened.workspace.workspaceId).toBe(h.store.workspace.workspaceId);
    expect((await reopened.projects.get(project.projectId)).headRevisionId).toBe(second);
    expect((await reopened.projects.getRevision(first)).lights[0].intensityScale).toBe(0.6);
    expect(readFileSync(new URL(await reopened.assets.resolveLocalUri(imported.assetId)))).toEqual(Buffer.from([255,216,0,1,2,255,217]));
    const plan=await reopened.projects.prepareRestore(project.projectId,first);
    const third=await reopened.projects.commitRevision(project.projectId,plan.expectedHead,plan.snapshot);
    expect(third).not.toBe(first);expect((await reopened.projects.getRevision(third)).parentRevisionId).toBe(second);
    expect((await reopened.projects.listRevisions(project.projectId)).items).toHaveLength(3);
  });
  it('allows one of two concurrent saves and leaves immutable history unchanged',async()=>{
    const h=await setup(),{project}=await h.imageProject();
    const results=await Promise.allSettled([h.store.projects.commitRevision(project.projectId,null,imageSnapshotFixture()),h.store.projects.commitRevision(project.projectId,null,imageSnapshotFixture(0.9))]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'HEAD_CONFLICT'}});
    const r=(await h.store.projects.listRevisions(project.projectId)).items[0];
    expect(()=>h.raw.prepare("UPDATE lighting_revisions SET lights_json='[]' WHERE revision_id=?").run(r.revisionId)).toThrow(/IMMUTABLE/);
  });
  it('takes a detached copy of caller input before asynchronous verification',async()=>{
    const h=await setup(),{project}=await h.imageProject(),snapshot=imageSnapshotFixture();
    const pending=h.store.projects.commitRevision(project.projectId,null,snapshot);
    snapshot.lights[0].intensityScale=999;
    const id=await pending;
    expect((await h.store.projects.getRevision(id)).lights[0].intensityScale).toBe(0.6);
  });
  it('refuses missing or modified source files without losing the old head',async()=>{
    const h=await setup(),{project,imported}=await h.imageProject();
    const first=await h.store.projects.commitRevision(project.projectId,null,imageSnapshotFixture());
    writeFileSync(h.files.path({kind:'relativePath',relativePath:imported.localRelativePath}),'changed');
    await expect(h.store.projects.commitRevision(project.projectId,first,imageSnapshotFixture())).rejects.toMatchObject({code:'ASSET_UNAVAILABLE'});
    expect((await h.store.projects.get(project.projectId)).headRevisionId).toBe(first);
    expect((await h.store.projects.listRevisions(project.projectId)).items).toHaveLength(1);
  });
  it.each([false,true])('atomically commits prepared map, assets and revision (create project: %s)',async(createProject)=>{
    const h=await setup();
    const store=createProject?await h.store.accountWorkspace({userId:nodeId()}):h.store;
    const projectId=createProject?nodeId():(await store.projects.create({
      workspaceId:store.workspace.workspaceId,name:'AR',syncMode:'localOnly',
    })).projectId;
    const f=nativeCaptureFixture(projectId);
    for(const a of [f.prepared.worldMap,f.prepared.preview!]){
      a.metadata.workspaceId=store.workspace.workspaceId;
      const file=h.files.path(a.locator);mkdirSync(join(file,'..'),{recursive:true});writeFileSync(file,a.metadata.kind);
      const info=await h.files.inspect(a.locator);a.metadata.byteSize=info.byteSize;a.metadata.sha256=info.sha256;
    }
    const snapshot=adaptNativeSnapshot(f.capture,f.prepared,{workspaceId:store.workspace.workspaceId,projectId,expectedDraftSeq:3,expectedStateRevision:7});
    h.raw.exec("CREATE TRIGGER reject_version BEFORE INSERT ON lighting_revisions BEGIN SELECT RAISE(ABORT,'forced failure'); END;");
    const input={projectId,expectedHead:null,snapshot,assets:[f.prepared.worldMap,f.prepared.preview!],map:f.prepared.map,
      ...(createProject?{newProjectName:'AR'}:{})};
    await expect(store.commitPrepared(input)).rejects.toMatchObject({code:'STORAGE_FAILURE'});
    expect(h.raw.prepare('SELECT count(*) n FROM assets').get()!.n).toBe(0);
    expect(h.raw.prepare('SELECT count(*) n FROM ar_maps').get()!.n).toBe(0);
    expect(h.raw.prepare('SELECT count(*) n FROM sync_operations').get()!.n).toBe(0);
    if(createProject)await expect(store.projects.get(projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    else expect((await store.projects.get(projectId)).headRevisionId).toBeUndefined();
    h.raw.exec('DROP TRIGGER reject_version');
    const revision=await store.commitPrepared(input);
    expect(await store.projects.get(projectId)).toMatchObject({headRevisionId:revision,syncMode:createProject?'cloud':'localOnly'});
    expect(h.raw.prepare('SELECT count(*) n FROM sync_operations').get()!.n).toBe(createProject?1:0);
    const plan=await store.projects.prepareRestore(projectId,revision);
    expect(plan.map?.mapId).toBe(f.capture.mapId);expect(plan.requiresRelocalization).toBe(true);
    const foreign=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'Other',syncMode:'localOnly'});
    await expect(store.projects.registerMap({...f.prepared.map,projectId:foreign.projectId})).rejects.toMatchObject({code:'INVALID_INPUT'});
  });
  it('detachFromCloud keeps local data, clears remote pointers and queues a delete',async()=>{
    const h=await setup();
    const p=await h.store.projects.create({workspaceId:h.store.workspace.workspaceId,name:'Cloud',syncMode:'cloud'});
    await h.store.projects.commitRevision(p.projectId,null,{schemaVersion:1,lights:[]});
    const detached=await h.store.projects.detachFromCloud(p.projectId);
    expect(detached.syncMode).toBe('localOnly');
    expect(h.raw.prepare('SELECT sync_mode FROM projects WHERE project_id=?').get(p.projectId)!.sync_mode).toBe('localOnly');
    expect(h.raw.prepare("SELECT kind FROM sync_operations WHERE project_id=? ORDER BY rowid DESC LIMIT 1").get(p.projectId)!.kind).toBe('delete');
    // 本地版本仍然在，可以继续编辑
    expect((await h.store.projects.listRevisions(p.projectId)).items).toHaveLength(1);
    expect((await h.store.projects.get(p.projectId)).syncMode).toBe('localOnly');
    // 已经是 localOnly 时是幂等的
    expect((await h.store.projects.detachFromCloud(p.projectId)).syncMode).toBe('localOnly');
  });
  it('persists cloud outbox with version/metadata/delete and rolls back on queue failure',async()=>{
    const h=await setup();
    const p=await h.store.projects.create({workspaceId:h.store.workspace.workspaceId,name:'Cloud',syncMode:'cloud'});
    expect(h.raw.prepare('SELECT count(*) n FROM sync_operations').get()!.n).toBe(1);
    h.raw.exec("CREATE TRIGGER fail_queue BEFORE INSERT ON sync_operations BEGIN SELECT RAISE(ABORT,'queue failure'); END;");
    await expect(h.store.projects.commitRevision(p.projectId,null,{schemaVersion:1,lights:[]})).rejects.toMatchObject({code:'STORAGE_FAILURE'});
    expect((await h.store.projects.get(p.projectId)).headRevisionId).toBeUndefined();
    expect((await h.store.projects.listRevisions(p.projectId)).items).toHaveLength(0);
    h.raw.exec('DROP TRIGGER fail_queue');
    await h.store.projects.commitRevision(p.projectId,null,{schemaVersion:1,lights:[]});
    await h.store.projects.updateMetadata(p.projectId,{name:'Renamed'});
    await expect(h.store.projects.updateMetadata(p.projectId,{syncMode:'localOnly'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    await h.store.projects.remove(p.projectId);
    expect(h.raw.prepare('SELECT kind FROM sync_operations ORDER BY rowid DESC LIMIT 1').get()!.kind).toBe('delete');
    expect((await h.store.projects.list(h.store.workspace.workspaceId)).projects).toHaveLength(0);
    const reopened=await h.reopen();await expect(reopened.projects.get(p.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    expect(h.store.workspace.accountUserId).toBeUndefined();
  });
  it('scopes ID lookups and queries to the workspace and paginates stable ties',async()=>{
    const h=await setup(),{project}=await h.imageProject();
    const a=await h.store.projects.commitRevision(project.projectId,null,imageSnapshotFixture());
    await h.store.projects.commitRevision(project.projectId,a,imageSnapshotFixture(0.9));
    const first=await h.store.projects.listRevisions(project.projectId,undefined,1);
    const next=await h.store.projects.listRevisions(project.projectId,first.nextCursor,1);
    expect(first.items[0].revisionId).not.toBe(next.items[0].revisionId);
    await expect(h.store.projects.list(h.store.workspace.workspaceId,first.nextCursor)).rejects.toMatchObject({code:'INVALID_INPUT'});
    const otherId=nodeId();h.raw.prepare('INSERT INTO workspaces(workspace_id,label,created_at) VALUES(?,?,?)').run(otherId,'other',new Date().toISOString());
    const other=await LocalStore.open({db:h.db,files:h.files,id:nodeId,workspaceId:otherId});
    await expect(other.projects.get(project.projectId)).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(other.projects.getRevision(a)).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(other.projects.list(h.store.workspace.workspaceId)).rejects.toMatchObject({code:'WORKSPACE_MISMATCH'});
  });
  it('emits durable updates, cancels queued notifications and isolates observers',async()=>{
    const h=await setup(),{project}=await h.imageProject(),seen:unknown[]=[];
    const off=h.store.projects.observe(project.projectId,p=>seen.push(p));
    h.store.projects.observe(project.projectId,()=>{throw new Error('broken UI');});
    await new Promise(r=>setTimeout(r,10));
    await h.store.projects.updateMetadata(project.projectId,{name:'Updated'});
    await new Promise(r=>setTimeout(r,10));
    expect(seen.length).toBe(2);off();off();
    await h.store.projects.remove(project.projectId);await new Promise(r=>setTimeout(r,10));
    expect(seen.length).toBe(2);
  });
  it('leaves schema and data intact when migration fails and rejects newer schemas',async()=>{
    const h=await setup();
    await expect(migrate(h.db,[{version:1,sql:''},{version:2,sql:''},{version:3,sql:''},{version:4,sql:''},{version:5,sql:''},{version:6,sql:''},{version:7,sql:'CREATE TABLE migration_probe(id); INVALID SQL;'}])).rejects.toThrow();
    expect(h.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(6);
    expect(h.raw.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='migration_probe'").get()!.n).toBe(0);
    h.raw.exec('PRAGMA user_version=99');
    await expect(migrate(h.db)).rejects.toMatchObject({code:'UNSUPPORTED_SCHEMA_VERSION'});
    expect(h.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(99);
  });
  it('does not insert metadata when copying fails or prepared file hashes are wrong',async()=>{
    const h=await setup();
    await expect(h.store.assets.importToPersistentStorage(pathToFileURL(join(h.root,'missing')).href,{workspaceId:h.store.workspace.workspaceId,kind:'image',contentType:'image/jpeg'})).rejects.toThrow();
    const prepared:PreparedAssetDTO={metadata:{assetId:nodeId(),workspaceId:h.store.workspace.workspaceId,kind:'image',contentType:'image/jpeg',byteSize:1,sha256:'0'.repeat(64)},
      locator:{kind:'relativePath',relativePath:'nonexistent'}};
    await expect(h.store.assets.registerPrepared(prepared)).rejects.toMatchObject({code:'ASSET_UNAVAILABLE'});
    expect(h.raw.prepare('SELECT count(*) n FROM assets').get()!.n).toBe(0);
  });
});
