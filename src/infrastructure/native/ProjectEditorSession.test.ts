import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {LocalStore} from '../storage/LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from '../storage/testing';
import {nativeCaptureFixture} from '../../dev/business/fixtures';
import {ProjectEditorSession} from './ProjectEditorSession';
const cleanups:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanups.splice(0).reverse())await f();});
async function setup(){
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-session-')),path=join(root,'db.sqlite');
  const files=new NodeFiles(join(root,'files'));let connection=nodeDatabase(path);
  const store=await LocalStore.open({db:connection.db,files,id:nodeId});
  cleanups.push(async()=>{await connection.db.close();rmSync(root,{recursive:true,force:true});});
  const p=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'AR project',syncMode:'localOnly'});
  const fixture=nativeCaptureFixture(p.projectId);
  for(const a of [fixture.prepared.worldMap,fixture.prepared.preview!]){
    const file=files.path(a.locator);mkdirSync(dirname(file),{recursive:true});writeFileSync(file,'synthetic '+a.metadata.kind);
  }
  const reader=async(mapId:string)=>({mapId,worldMap:await files.inspect({kind:'nativeArchive',mapId,part:'worldMap'}),
    preview:await files.inspect({kind:'nativeArchive',mapId,part:'reference'})});
  return {root,files,store,p,capture:fixture.capture,reader,raw:connection.raw,
    async reopen(){await connection.db.close();connection=nodeDatabase(path);return LocalStore.open({db:connection.db,files,id:nodeId});}};
}
describe('native-to-project persistence boundary (synthetic native capture, real SQLite/files)',()=>{
  it('saves an authoritative capture and reopens the project/map/light reference after database restart',async()=>{
    const h=await setup(),session=new ProjectEditorSession(h.store,h.p.projectId,h.reader);
    expect((await session.open()).mapId).toBeUndefined();
    const revision=await session.save({...h.capture,ambientExposure:0.85},3,7);
    const reopened=await h.reopen();
    const opened=await new ProjectEditorSession(reopened,h.p.projectId,h.reader).open();
    expect(opened.projectName).toBe('AR project');expect(opened.headRevisionId).toBe(revision);
    expect(opened.revisionId).toBe(revision);expect(opened.mapId).toBe(h.capture.mapId);
    expect(opened.lights?.[0].intensityScale).toBe(h.capture.lights[0].intensityScale);
    expect(opened.ambientExposure).toBe(0.85);
    expect(opened.referenceImageUri).toContain('reference');
    const rows=await reopened.projects.getRevision(revision);
    expect(JSON.stringify(rows)).not.toContain('file:');
    expect((await reopened.projects.getMap(rows.mapId!)).projectId).toBe(h.p.projectId);
  });
  it('keeps the captured expectedHead and refuses to overwrite another editor save',async()=>{
    const h=await setup(),a=new ProjectEditorSession(h.store,h.p.projectId,h.reader),b=new ProjectEditorSession(h.store,h.p.projectId,h.reader);
    await a.open();await b.open();
    const first=await a.save(h.capture,3,7);
    await expect(b.save(h.capture,3,7)).rejects.toMatchObject({code:'HEAD_CONFLICT'});
    expect((await h.store.projects.get(h.p.projectId)).headRevisionId).toBe(first);
  });
  it('does not persist assets or versions when native files are absent or the transaction fails',async()=>{
    const h=await setup(),session=new ProjectEditorSession(h.store,h.p.projectId,h.reader);
    await session.open();
    h.raw.exec("CREATE TRIGGER force_fail BEFORE INSERT ON lighting_revisions BEGIN SELECT RAISE(ABORT,'save failure'); END;");
    await expect(session.save(h.capture,3,7)).rejects.toMatchObject({code:'STORAGE_FAILURE'});
    expect(h.raw.prepare('SELECT count(*) n FROM assets').get()!.n).toBe(0);
    expect((await h.store.projects.get(h.p.projectId)).headRevisionId).toBeUndefined();
    await expect(session.save({...h.capture,mapId:nodeId()},3,7)).rejects.toThrow();
    expect((await h.store.projects.listRevisions(h.p.projectId)).items).toHaveLength(0);
  });
});

it('persists and restores a zero-light AR revision with its map and SQL space',async()=>{
  const h=await setup(),session=new ProjectEditorSession(h.store,h.p.projectId,h.reader);
  await session.open();const revision=await session.save({...h.capture,lights:[]},3,7);
  const row=h.raw.prepare('SELECT space,map_id,schema_version FROM lighting_revisions WHERE revision_id=?').get(revision);
  expect(row).toMatchObject({space:'arWorld',map_id:h.capture.mapId,schema_version:2});
  const reopened=await h.reopen(),opened=await new ProjectEditorSession(reopened,h.p.projectId,h.reader).open();
  expect(opened.ambientExposure).toBe(0.50);
  expect(opened.lights).toEqual([]);expect(opened.mapId).toBe(h.capture.mapId);
});
