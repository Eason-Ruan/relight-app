import {CloudDatabase} from './CloudDatabase';
import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';
it('deploys with Apple explicitly disabled, keeps data protected, rejects malformed URLs',async()=>{
 const root=mkdtempSync(join(tmpdir(),'cloud-config-'));
 const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),appleEnabled:false,verifyApple:async()=>{throw new Error('Must not run');}});
 const server=createCloudServer(service);await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 const url='http://127.0.0.1:'+(server.address() as {port:number}).port;
 try{
   expect(await (await fetch(url+'/v1/config')).json()).toMatchObject({auth:{apple:false}});
   expect((await fetch(url+'/v1/auth/challenge',{method:'POST'})).status).toBe(503);
   expect((await fetch(url+'/v1/projects')).status).toBe(401);
   expect((await fetch(url+'/v1/%ZZ')).status).toBe(400);
   expect(service.db.raw.prepare('SELECT count(*) n FROM users').get()!.n).toBe(0);
 }finally{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));service.db.close();rmSync(root,{recursive:true,force:true});}
});

it('upgrades a version-1 server database without losing users or projects',()=>{
 const root=mkdtempSync(join(tmpdir(),'cloud-migrate-')),path=join(root,'db.sqlite');
 let db=new CloudDatabase(path);
 try{db.raw.exec('DROP TABLE account_profiles;DROP TABLE account_deletions;DROP TABLE deleted_objects;DROP TABLE email_codes;DROP TABLE email_accounts;DROP TABLE library_backups;PRAGMA user_version=1;');db.raw.prepare('INSERT INTO users VALUES(?,?,?)').run('old-user','old-apple','2026-11-01T00:00:00.000Z');}
 finally{db.close();}
 db=new CloudDatabase(path);
 try{expect(db.raw.prepare('PRAGMA user_version').get()!.user_version).toBe(7);expect(db.raw.prepare('SELECT user_id FROM users').get()!.user_id).toBe('old-user');expect(db.raw.prepare('SELECT count(*) n FROM library_backups').get()!.n).toBe(0);expect(db.raw.prepare('SELECT count(*) n FROM email_accounts').get()!.n).toBe(0);expect(db.raw.prepare('SELECT count(*) n FROM account_deletions').get()!.n).toBe(0);}
 finally{db.close();rmSync(root,{recursive:true,force:true});}
});
