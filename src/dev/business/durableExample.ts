/** Executable disk-persistence example. Requires Node, not an iPhone or simulated SQLite. */
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {randomUUID} from 'node:crypto';
import {LocalStore} from '../../infrastructure/storage/LocalStore';
import {nodeDatabase,NodeFiles,nodeId} from '../../infrastructure/storage/testing';
import {imageSnapshotFixture} from './fixtures';
export async function runDurableExample(directory:string,log:(message:string)=>void=console.log){
  mkdirSync(directory,{recursive:true});
  const dataDir=join(directory,randomUUID());mkdirSync(dataDir);
  const path=join(dataDir,'projects.sqlite'),files=new NodeFiles(join(dataDir,'assets'));
  const source=join(dataDir,'sample-image.bin');
  // Synthetic media and lighting, actual immutable disk files and database transactions.
  writeFileSync(source,Buffer.from([255,216,1,2,3,255,217]));
  let connection=nodeDatabase(path);
  try{
    const store=await LocalStore.open({db:connection.db,files,id:nodeId});
    const imported=await store.assets.importToPersistentStorage(pathToFileURL(source).href,{workspaceId:store.workspace.workspaceId,kind:'image',contentType:'image/jpeg'});
    const {localRelativePath:_,...asset}=imported;
    const p=await store.projects.create({workspaceId:store.workspace.workspaceId,name:'磁盘持久保存示例',sourceAsset:asset,syncMode:'localOnly'});
    const first=await store.projects.commitRevision(p.projectId,null,imageSnapshotFixture(0.6));
    const second=await store.projects.commitRevision(p.projectId,first,imageSnapshotFixture(0.9));
    await connection.db.close();connection=nodeDatabase(path);
    const reopened=await LocalStore.open({db:connection.db,files,id:nodeId});
    const actual=await reopened.projects.get(p.projectId);
    if(actual.headRevisionId!==second)throw new Error('Reopened head mismatch');
    const plan=await reopened.projects.prepareRestore(p.projectId,first);
    const third=await reopened.projects.commitRevision(p.projectId,plan.expectedHead,plan.snapshot);
    log('REAL DISK: '+path);
    log('Reopen verified; restore creates a NEW revision '+third+'.');
    log('Lighting/media input is synthetic. This does not run ARKit or the Expo iPhone adapter.');
    return {databasePath:path,projectId:p.projectId,revisions:[first,second,third]};
  }finally{await connection.db.close();}
}
