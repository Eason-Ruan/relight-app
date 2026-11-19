import {afterEach,expect,it} from 'vitest';
import {mkdtempSync,writeFileSync,unlinkSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import {LocalStore} from '../infrastructure/storage/LocalStore';
import {NodeFiles,nodeDatabase,nodeId} from '../infrastructure/storage/testing';
import {ProjectBridge} from './ProjectBridge';
const cleanup:(()=>Promise<void>)[]=[];
afterEach(async()=>{for(const f of cleanup.splice(0).reverse())await f();});
async function setup(){
 const root=mkdtempSync(join(tmpdir(),'studio-bridge-')),dbPath=join(root,'local.sqlite'),files=new NodeFiles(join(root,'files'));
 let c=nodeDatabase(dbPath);let store=await LocalStore.open({db:c.db,files,id:nodeId});
 cleanup.push(async()=>{await c.db.close();rmSync(root,{recursive:true,force:true});});
 return {root,get store(){return store;},async reopen(){await c.db.close();c=nodeDatabase(dbPath);store=await LocalStore.open({db:c.db,files,id:nodeId});return new ProjectBridge(store);}};
}
it('frontend image create/rename/reopen/delete uses persistent media and SQLite',async()=>{
 const h=await setup(),b=new ProjectBridge(h.store),source=join(h.root,'source.jpg');writeFileSync(source,Buffer.from([255,216,255,217]));
 const id=await b.importImage(pathToFileURL(source).href,'image/jpeg');unlinkSync(source);await b.rename(id,'重命名');
 const reopened=await h.reopen(),rows=await reopened.list();
 expect(rows).toMatchObject([{id,name:'重命名',source:'photo',lightCount:0}]);
 const p=await h.store.projects.get(id);expect(await h.store.assets.resolveLocalUri(p.sourceAssetId!)).toContain('file:');
 expect(rows[0].createdAt).toBe(p.createdAt);
 await reopened.remove(id);expect(await reopened.list()).toEqual([]);
});
it('camera metadata exists without pretending a native capture has occurred',async()=>{
 const h=await setup(),b=new ProjectBridge(h.store),id=await b.createCamera();
 expect((await b.list())[0]).toMatchObject({id,source:'camera',lightCount:0});
 expect((await h.store.projects.get(id)).headRevisionId).toBeUndefined();
 expect((await h.store.projects.listRevisions(id)).items).toHaveLength(0);
});
it('keeps a signed-in photo project local until the user selects cloud upload',async()=>{
 const h=await setup(),account=await h.store.accountWorkspace({userId:'owner'}),bridge=new ProjectBridge(account);
 const source=join(h.root,'local-only.jpg');writeFileSync(source,Buffer.from([255,216,255,217]));
 const id=await bridge.importImage(pathToFileURL(source).href,'image/jpeg');
 await bridge.rename(id,'本机修改');
 expect((await account.projects.get(id)).syncMode).toBe('localOnly');
 expect(await account.syncQueue.listPending(account.workspace.workspaceId)).toEqual([]);
 await account.projects.updateMetadata(id,{syncMode:'cloud'});
 expect((await account.syncQueue.listPending(account.workspace.workspaceId)).some(operation=>operation.projectId===id)).toBe(true);
});
it('account scoped queries cannot read another account project',async()=>{
 const h=await setup(),a=await h.store.accountWorkspace({userId:'user-a'}),b=await h.store.accountWorkspace({userId:'user-b'});
 const id=await new ProjectBridge(a).createCamera();
 expect(await new ProjectBridge(b).list()).toEqual([]);
 await expect(new ProjectBridge(b).rename(id,'wrong')).rejects.toBeDefined();
});
it('frontend summaries include subsequent pages',async()=>{
 const h=await setup(),b=new ProjectBridge(h.store);
 for(let i=0;i<101;i++)await b.createCamera();
 expect(await b.list()).toHaveLength(101);
});
it('legacy video records stay in storage while photo and live projects remain available',async()=>{
 const h=await setup(),b=new ProjectBridge(h.store),source=join(h.root,'source.mov');writeFileSync(source,Buffer.from([1,2,3]));
 const video=await h.store.assets.importToPersistentStorage(pathToFileURL(source).href,{workspaceId:h.store.workspace.workspaceId,kind:'video',contentType:'video/quicktime'});
 const {localRelativePath:_,...metadata}=video;
 const legacy=await h.store.projects.create({workspaceId:h.store.workspace.workspaceId,name:'旧视频',sourceAsset:metadata,syncMode:'localOnly'});
 const camera=await b.createCamera();
 const rows=await b.list();
 expect(rows.map(row=>row.id)).toEqual([camera]);
 expect(await h.store.projects.get(legacy.projectId)).toMatchObject({name:'旧视频'});
});
