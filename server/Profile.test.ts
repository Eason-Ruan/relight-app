import {afterEach,describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';

const roots:string[]=[];
afterEach(()=>{for(const root of roots.splice(0))rmSync(root,{recursive:true,force:true});});
async function serviceFor(subject:string){
  const root=mkdtempSync(join(tmpdir(),'relight-profile-'));roots.push(root);
  const service=new CloudService({databasePath:join(root,'cloud.sqlite'),objectsPath:join(root,'objects'),verifyApple:async()=>({sub:subject})});
  const challenge=service.challenge();
  const credential=await service.signIn({challengeId:challenge.challengeId,identityToken:'TEST-ONLY'});
  return {service,identity:service.authenticate('Bearer '+credential.token)};
}
describe('account profile',()=>{
  it('stores editable fields and avatar under the signed-in user',async()=>{
    const {service,identity}=await serviceFor('profile-user');
    try{
      const jpeg='data:image/jpeg;base64,'+Buffer.from([0xff,0xd8,0xff,0xd9]).toString('base64');
      const saved=service.updateProfile(identity,{displayName:'小明',region:'香港',age:22,school:'大学',bio:'摄影爱好者',avatarDataUri:jpeg});
      expect(saved).toMatchObject({displayName:'小明',region:'香港',age:22,school:'大学',avatarDataUri:jpeg});
      expect(service.account(identity).user.displayName).toBe('小明');
      expect(()=>service.updateProfile(identity,{displayName:' ',region:'',age:null,school:'',bio:'',avatarDataUri:null})).toThrow();
      expect(()=>service.updateProfile(identity,{displayName:'x',region:'',age:121,school:'',bio:'',avatarDataUri:null})).toThrow();
      expect(()=>service.updateProfile(identity,{displayName:'x',region:'',age:null,school:'',bio:'',avatarDataUri:'data:image/jpeg;base64,YWJj'})).toThrow();
    }finally{service.db.close();}
  });
  it('requires a session and reads the same cloud profile on a new login',async()=>{
    const {service,identity}=await serviceFor('profile-http-user');
    const first=service.challenge();
    const secondCredential=await service.signIn({challengeId:first.challengeId,identityToken:'TEST-ONLY'});
    const server=createCloudServer(service);
    await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
    const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
    try{
      expect((await fetch(base+'/v1/profile')).status).toBe(401);
      const input={displayName:'云端用户',region:'香港',age:null,school:'',bio:'',avatarDataUri:null};
      const put=await fetch(base+'/v1/profile',{method:'PUT',headers:{Authorization:'Bearer '+secondCredential.token,'Content-Type':'application/json'},body:JSON.stringify(input)});
      expect(put.status).toBe(200);
      const read=await fetch(base+'/v1/profile',{headers:{Authorization:'Bearer '+secondCredential.token}});
      expect(await read.json()).toMatchObject(input);
      expect(service.profile(identity).displayName).toBe('云端用户');
      expect((await fetch(base+'/v1/profile',{method:'PUT',headers:{Authorization:'Bearer '+secondCredential.token,'Content-Type':'application/json'},body:JSON.stringify({...input,age:121})})).status).toBe(400);
    }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();}
  });
});
