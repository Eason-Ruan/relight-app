import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import schema1 from './schema-v1.json';
import {nodeDatabase,NodeFiles,nodeId} from './testing';
import {LocalStore} from './LocalStore';
import {migrate,migrations} from './migrations';
import {presetFixture} from '../../dev/business/fixtures';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
describe('local storage migrations and durable outbox',()=>{
  it('opens a version 5 database without rewriting existing camera plans',async()=>{
    const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-camera-upgrade-')),c=nodeDatabase(join(root,'db.sqlite'));
    cleanup.push(async()=>{await c.db.close();rmSync(root,{recursive:true,force:true});});
    await migrate(c.db,migrations.slice(0,5));
    const camera={...presetFixture(),schemaVersion:2,lightIntents:presetFixture().lightIntents.map(light=>({
      ...light,kind:'point' as const,enabled:true,cameraPositionM:{x:0,y:0,z:-1},
      cameraOrientationQuat:[0,0,0,1] as const,ambientExposure:.75,
    }))};
    const now=camera.createdAt;
    c.raw.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run('guest',null,'Guest',now);
    c.raw.prepare('INSERT INTO presets(preset_id,workspace_id,name,head_preset_revision_id,created_at,updated_at) VALUES(?,?,?,?,?,?)')
      .run(camera.presetId,'guest','Camera plan',null,now,now);
    c.raw.prepare('INSERT INTO preset_revisions(preset_revision_id,workspace_id,preset_id,schema_version,light_intents_json,created_at) VALUES(?,?,?,?,?,?)')
      .run(camera.presetRevisionId,'guest',camera.presetId,2,JSON.stringify(camera.lightIntents),now);
    c.raw.prepare('UPDATE presets SET head_preset_revision_id=? WHERE preset_id=?').run(camera.presetRevisionId,camera.presetId);
    const store=await LocalStore.open({db:c.db,files:new NodeFiles(join(root,'files')),id:nodeId});
    expect(c.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(6);
    expect(await store.presets.getRevision(camera.presetRevisionId)).toEqual(camera);
    expect((await store.library.snapshot()).presets[0].headPresetRevisionId).toBe(camera.presetRevisionId);
  });
  it('upgrades old guest projects, templates and unsent queues without clearing data',async()=>{
    const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-upgrade-')),c=nodeDatabase(join(root,'db.sqlite'));
    cleanup.push(async()=>{await c.db.close();rmSync(root,{recursive:true,force:true});});
    c.raw.exec(schema1);c.raw.exec('PRAGMA user_version=1');
    const now='2026-11-04T12:00:00.000Z';
    c.raw.prepare('INSERT INTO workspaces VALUES(?,?,?,?)').run('guest',null,'Guest',now);
    c.raw.prepare('INSERT INTO projects(project_id,workspace_id,name,sync_mode,created_at,updated_at) VALUES(?,?,?,?,?,?)').run('project','guest','Old','cloud',now,now);
    c.raw.prepare('INSERT INTO sync_operations(op_id,workspace_id,project_id,kind,state,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run('old-op','guest','project','upsert','pending',now,now);
    const store=await LocalStore.open({db:c.db,files:new NodeFiles(join(root,'files')),id:nodeId});
    expect(c.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(6);
    expect((await store.projects.get('project')).name).toBe('Old');
    const pending=await store.syncQueue.claim();expect(pending?.operation.opId).toBe('old-op');
    expect(pending?.request.document.project.name).toBe('Old');
    expect(()=>c.raw.prepare("UPDATE sync_operations SET payload_json='{}' WHERE op_id='old-op'").run()).toThrow(/IMMUTABLE/);
    expect(()=>c.raw.prepare("UPDATE sync_operations SET request_json='{}' WHERE op_id='old-op'").run()).toThrow(/IMMUTABLE/);
    await expect(migrate(c.db,[{version:1,sql:''},{version:2,sql:''},{version:3,sql:''},{version:4,sql:''},{version:5,sql:''},{version:6,sql:''},{version:7,sql:'CREATE TABLE partial(id);INVALID SQL;'}])).rejects.toThrow();
    expect(c.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(6);
    expect(c.raw.prepare("SELECT count(*) n FROM sqlite_schema WHERE name='partial'").get()!.n).toBe(0);
  });
  it('does not let a second worker claim an active lease or bypass a failed predecessor',async()=>{
    const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-queue-')),c=nodeDatabase(join(root,'db.sqlite'));
    cleanup.push(async()=>{await c.db.close();rmSync(root,{recursive:true,force:true});});
    const s=await LocalStore.open({db:c.db,files:new NodeFiles(join(root,'files')),id:nodeId});
    const p=await s.projects.create({workspaceId:s.workspace.workspaceId,name:'Cloud',syncMode:'cloud'});
    await s.projects.updateMetadata(p.projectId,{name:'Second'});
    const first=await s.syncQueue.claim();expect(first).not.toBeNull();
    expect(await s.syncQueue.claim()).toBeNull();
    await s.syncQueue.markFailed(first!.operation.opId,'offline');
    expect(await s.syncQueue.claim()).toBeNull();
    const retried=await s.syncQueue.claim(true);
    expect(retried?.request).toEqual(first!.request);
    expect(retried?.operation.opId).toBe(first!.operation.opId);
  });
  it('claims only a selected project while leaving other uploads queued',async()=>{
    const root=mkdtempSync(join(process.env.TEMP??tmpdir(),'relight-select-')),c=nodeDatabase(join(root,'db.sqlite'));
    cleanup.push(async()=>{await c.db.close();rmSync(root,{recursive:true,force:true});});
    const s=await LocalStore.open({db:c.db,files:new NodeFiles(join(root,'files')),id:nodeId});
    const first=await s.projects.create({workspaceId:s.workspace.workspaceId,name:'First',syncMode:'cloud'});
    const second=await s.projects.create({workspaceId:s.workspace.workspaceId,name:'Second',syncMode:'cloud'});
    const selected=await s.syncQueue.claim(false,new Set([second.projectId]));
    expect(selected?.operation.projectId).toBe(second.projectId);
    const other=await s.syncQueue.claim(false,new Set([first.projectId]));
    expect(other?.operation.projectId).toBe(first.projectId);
  });
});
