import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';

it('deletes one personal plan from current and historical backups and blocks reupload',async()=>{
  const root=mkdtempSync(join(tmpdir(),'relight-library-delete-'));
  const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),verifyApple:async()=>({sub:'library-delete-test'})});
  const server=createCloudServer(service);
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const challenge=service.challenge();
    const credential=await service.signIn({challengeId:challenge.challengeId,identityToken:'test'});
    const user=service.authenticate('Bearer '+credential.token);
    const snapshot={schemaVersion:1 as const,workspaceId:user.workspaceId,favorites:[],presets:[],photoGroups:[
      {id:'plan-one',name:'First',createdAt:'2026-11-17T00:00:00.000Z',lights:[{id:'light-one',kind:'area' as const,u:.2,v:.3,zPreview:1,intensity:.7,rgb:[1,.5,.2] as const,areaSize:.8,softness:.6}]},
      {id:'plan-two',name:'Second',createdAt:'2026-11-17T00:00:00.000Z',lights:[{id:'light-two',kind:'area' as const,u:.2,v:.3,zPreview:1,intensity:.7,rgb:[1,.5,.2] as const,areaSize:.8,softness:.6}]},
    ]};
    const first=service.backupLibrary(user,snapshot);
    const alreadyFiltered=service.backupLibrary(user,{...snapshot,photoGroups:snapshot.photoGroups.slice(1)});
    expect(service.readLibrary(user,first.backupId).photoGroups).toHaveLength(2);
    const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
    const deletion=await fetch(base+'/v1/library/items/plan-one',{method:'DELETE',headers:{Authorization:'Bearer '+credential.token}});
    expect(deletion.status).toBe(200);
    expect(await deletion.json()).toEqual({deleted:true,itemId:'plan-one'});
    const remote=await fetch(base+'/v1/library/deletions',{headers:{Authorization:'Bearer '+credential.token}});
    expect(await remote.json()).toEqual(['plan-one']);
    expect(service.listLibraryDeletions(user)).toEqual(['plan-one']);
    expect(service.listLibrary(user)).toHaveLength(1);
    expect(service.readLibrary(user,alreadyFiltered.backupId).photoGroups.map(item=>item.id)).toEqual(['plan-two']);
    const repeated=service.backupLibrary(user,snapshot);
    expect(service.readLibrary(user,repeated.backupId).photoGroups.map(item=>item.id)).toEqual(['plan-two']);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();rmSync(root,{recursive:true,force:true});}
});
