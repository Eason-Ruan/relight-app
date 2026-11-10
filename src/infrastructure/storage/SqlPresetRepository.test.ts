import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync,writeFileSync,readFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {LocalStore} from './LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from './testing';
import type {LightTranslationService} from '../../features/translation/models/contracts';
import type {SceneReferenceDTO} from '../../core/models/lighting';
import {imageSnapshotFixture,presetFixture} from '../../dev/business/fixtures';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const c of cleanup.splice(0).reverse())await c();});
const reference:SceneReferenceDTO={space:'imageUV',originUV:{u:0.5,v:0.5},orientationQuat:[0,0,0,1],uvPerUnit:0.1,zPreviewPerUnit:1};
// Owner test double provides scripted results. These tests prove storage/contracts, not geometry.
function owner():LightTranslationService{return {extract:()=>({status:'resolved',value:presetFixture().lightIntents}),
  resolve:()=>({status:'missingReference',missing:['subject']}),translateColor:()=>({status:'unsupportedCapability',unsupported:['test-only']})};}
async function setup(translation?:LightTranslationService){
  const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-preset-')),path=join(root,'db.sqlite'),files=new NodeFiles(join(root,'files'));
  let connection=nodeDatabase(path);
  const store=await LocalStore.open({db:connection.db,files,id:nodeId,translation,now:()=> '2026-11-04T12:00:00.000Z'});
  cleanup.push(async()=>{await connection.db.close();rmSync(root,{recursive:true,force:true});});
  async function source(){
    const path=join(root,'image');writeFileSync(path,'synthetic image');
    const imported=await store.assets.importToPersistentStorage(pathToFileURL(path).href,{workspaceId:store.workspace.workspaceId,kind:'image',contentType:'image/jpeg'});
    const {localRelativePath:_,...asset}=imported;
    const p=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'Portrait',syncMode:'localOnly',sourceAsset:asset});
    const revision=await store.projects.commitRevision(p.projectId,null,imageSnapshotFixture());
    return {p,revision};
  }
  return {store,source,raw:connection.raw,files,db:connection.db,async reopen(){
    await connection.db.close();connection=nodeDatabase(path);return LocalStore.open({db:connection.db,files,id:nodeId,translation});
  }};
}
describe('durable personal template versions',()=>{
  it('imports with new local IDs and survives database close/reopen',async()=>{
    const h=await setup(),input=presetFixture(),imported=await h.store.presets.importRevision(input,{name:'Key light'});
    expect(imported.presetId).not.toBe(input.presetId);expect(imported.presetRevisionId).not.toBe(input.presetRevisionId);
    input.lightIntents[0].intensityScale=9;
    const reopened=await h.reopen();
    expect((await reopened.presets.get(imported.presetId)).name).toBe('Key light');
    expect((await reopened.presets.getRevision(imported.presetRevisionId)).lightIntents[0].intensityScale).toBe(0.6);
    expect((await reopened.presets.listMine(reopened.workspace.workspaceId)).presets).toHaveLength(1);
  });
  it('appends immutable versions and rejects concurrent stale heads',async()=>{
    const h=await setup(),first=await h.store.presets.importRevision(presetFixture());
    const intents=structuredClone(first.lightIntents);intents[0].intensityScale=2;
    const results=await Promise.allSettled([
      h.store.presets.commitRevision(first.presetId,first.presetRevisionId,{schemaVersion:1,lightIntents:intents}),
      h.store.presets.commitRevision(first.presetId,first.presetRevisionId,{schemaVersion:1,lightIntents:intents})]);
    expect(results.filter(r=>r.status==='fulfilled')).toHaveLength(1);
    expect(results.find(r=>r.status==='rejected')).toMatchObject({reason:{code:'HEAD_CONFLICT'}});
    expect((await h.store.presets.getRevision(first.presetRevisionId)).lightIntents[0].intensityScale).toBe(0.6);
    expect((await h.store.presets.listRevisions(first.presetId)).items).toHaveLength(2);
    expect(()=>h.raw.prepare("UPDATE preset_revisions SET light_intents_json='[]' WHERE preset_revision_id=?").run(first.presetRevisionId)).toThrow(/IMMUTABLE/);
  });
  it('does not create a template or change project head on missing reference/missing owner',async()=>{
    const h=await setup(),{p,revision}=await h.source();
    expect(await h.store.presets.saveFromLightingRevision(revision,null)).toEqual({status:'missingReference',missing:['subject','scale']});
    await expect(h.store.presets.saveFromLightingRevision(revision,reference)).rejects.toMatchObject({code:'NOT_IMPLEMENTED'});
    expect((await h.store.presets.listMine(h.store.workspace.workspaceId)).presets).toHaveLength(0);
    expect((await h.store.projects.get(p.projectId)).headRevisionId).toBe(revision);
  });
  it('extracts only a saved full snapshot through the injected owner and supports append to a personal preset',async()=>{
    const h=await setup(owner()),{p,revision}=await h.source();
    const result=await h.store.presets.saveFromLightingRevision(revision,reference,{name:'Extracted'});
    expect(result.status).toBe('resolved');if(result.status!=='resolved')throw new Error('unexpected');
    const old=result.value;
    const appended=await h.store.presets.saveFromLightingRevision(revision,reference,{presetId:old.presetId,expectedHead:old.presetRevisionId,name:'Updated'});
    expect(appended.status).toBe('resolved');
    expect((await h.store.presets.get(old.presetId)).name).toBe('Updated');
    expect((await h.store.presets.listRevisions(old.presetId)).items).toHaveLength(2);
    expect((await h.store.projects.get(p.projectId)).headRevisionId).toBe(revision);
    expect(JSON.stringify(old)).not.toContain('mapId');expect(JSON.stringify(old)).not.toContain('localRelativePath');
  });
  it('rolls back new preset and head when version insertion fails',async()=>{
    const h=await setup();
    h.raw.exec("CREATE TRIGGER fail_preset BEFORE INSERT ON preset_revisions BEGIN SELECT RAISE(ABORT,'forced'); END;");
    await expect(h.store.presets.importRevision(presetFixture())).rejects.toMatchObject({code:'STORAGE_FAILURE'});
    expect(h.raw.prepare('SELECT count(*) n FROM presets').get()!.n).toBe(0);
    expect(h.raw.prepare('SELECT count(*) n FROM preset_revisions').get()!.n).toBe(0);
  });
  it('rejects owner output containing private fields without partial template writes',async()=>{
    const p=owner(),h=await setup({...p,extract:()=>({status:'resolved',value:[{...presetFixture().lightIntents[0],worldMap:'private-map'}]})});
    const {revision}=await h.source();
    await expect(h.store.presets.saveFromLightingRevision(revision,reference)).rejects.toMatchObject({code:'INVALID_INPUT'});
    expect(h.raw.prepare('SELECT count(*) n FROM presets').get()!.n).toBe(0);
  });
  it('paginates tied dates, refuses mixed cursor scopes and isolates workspaces',async()=>{
    const h=await setup(),a=await h.store.presets.importRevision(presetFixture()),b=await h.store.presets.importRevision(presetFixture());
    const first=await h.store.presets.listMine(h.store.workspace.workspaceId,undefined,1);
    const second=await h.store.presets.listMine(h.store.workspace.workspaceId,first.nextCursor,1);
    expect(new Set([first.presets[0].presetId,second.presets[0].presetId]).size).toBe(2);
    await expect(h.store.presets.listRevisions(a.presetId,first.nextCursor)).rejects.toMatchObject({code:'INVALID_INPUT'});
    const other=nodeId();h.raw.prepare('INSERT INTO workspaces(workspace_id,label,created_at) VALUES(?,?,?)').run(other,'Other','2026-11-04T12:00:00.000Z');
    const isolated=await LocalStore.open({db:h.db,files:h.files,id:nodeId,workspaceId:other});
    await expect(isolated.presets.get(a.presetId)).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(isolated.presets.getRevision(b.presetRevisionId)).rejects.toMatchObject({code:'NOT_FOUND'});
    await expect(isolated.presets.listMine(h.store.workspace.workspaceId)).rejects.toMatchObject({code:'WORKSPACE_MISMATCH'});
  });
  it('soft deletes personal library entries without deleting a saved project source revision',async()=>{
    const h=await setup(),{p,revision}=await h.source(),imported=await h.store.presets.importRevision(presetFixture());
    const saved=await h.store.projects.commitRevision(p.projectId,revision,imageSnapshotFixture(),imported.presetRevisionId);
    await h.store.presets.rename(imported.presetId,'Renamed');await h.store.presets.remove(imported.presetId);
    expect((await h.store.presets.listMine(h.store.workspace.workspaceId)).presets).toHaveLength(0);
    await expect(h.store.presets.getRevision(imported.presetRevisionId)).rejects.toMatchObject({code:'NOT_FOUND'});
    expect((await h.store.projects.getRevision(saved)).sourcePresetRevisionId).toBe(imported.presetRevisionId);
    expect(h.raw.prepare('SELECT count(*) n FROM preset_revisions WHERE preset_revision_id=?').get(imported.presetRevisionId)!.n).toBe(1);
  });
  it('notifies after commit and never after a rejected template write',async()=>{
    const h=await setup();let events=0;const off=h.store.presetEvents.subscribe(()=>events++);
    const a=await h.store.presets.importRevision(presetFixture());expect(events).toBe(1);
    await expect(h.store.presets.commitRevision(a.presetId,'old-head',{schemaVersion:1,lightIntents:a.lightIntents})).rejects.toMatchObject({code:'HEAD_CONFLICT'});
    expect(events).toBe(1);off();off();await h.store.presets.rename(a.presetId,'Changed');expect(events).toBe(1);
  });
});

describe('delivered preset import document',()=>{
  it('imports the shipped JSON sample through strict production validation',async()=>{
    const h=await setup();
    const document=JSON.parse(readFileSync(join(process.cwd(),'docs/business/examples/preset-v1.json'),'utf8'));
    const version=await h.store.presets.importRevision(document);
    expect(version.lightIntents).toEqual(document.lightIntents);
    expect(version.presetRevisionId).not.toBe(document.presetRevisionId);
  });
});
