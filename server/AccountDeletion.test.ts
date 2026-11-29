import {expect,it} from 'vitest';
import {existsSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';

it('schedules account deletion for seven days, allows recovery, then purges due data',async()=>{
  const root=mkdtempSync(join(tmpdir(),'relight-delete-'));
  const sent:{code:string;purpose:string}[]=[];
  let now=Date.now();
  const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),appleEnabled:false,
    verifyApple:async()=>{throw new Error('unexpected Apple login');},now:()=>now,
    email:{secret:'account-deletion-test-secret-over-thirty-two-characters',sendCode:async(_email,code,purpose)=>{sent.push({code,purpose});}}});
  const server=createCloudServer(service);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const request=async(path:string,method:string,body?:unknown,token?:string)=>{
    const response=await fetch(base+path,{method,headers:{...(body?{'Content-Type':'application/json'}:{}),...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});
    return {status:response.status,body:await response.json() as Record<string,any>};
  };
  const email='user@example.com';
  try{
    expect((await request('/v1/auth/email/register-start','POST',{email})).status).toBe(202);
    const verified=await request('/v1/auth/email/register-verify','POST',{email,code:sent.at(-1)!.code});
    const created=await request('/v1/auth/email/register-complete','POST',{email,registrationToken:verified.body.registrationToken,displayName:'测试用户',password:'Passw0rd123'});
    const token=created.body.token as string,userId=created.body.user.userId as string;
    const objectPath=join(root,'objects','test-object');
    writeFileSync(objectPath,'account asset');
    service.db.raw.prepare('INSERT INTO assets(user_id,asset_id,metadata_json,object_key,ready) VALUES(?,?,?,?,1)').run(userId,'test-asset','{}','test-object');
    expect((await request('/v1/account/delete-code','POST',undefined,token)).status).toBe(202);
    expect(sent.at(-1)!.purpose).toBe('delete');
    const wrongCode=sent.at(-1)!.code==='000000'?'111111':'000000';
    expect((await request('/v1/account','DELETE',{code:wrongCode},token)).status).toBe(401);
    const scheduled=await request('/v1/account','DELETE',{code:sent.at(-1)!.code},token);
    expect(scheduled.status).toBe(200);
    expect(Date.parse(scheduled.body.deleteAfter)).toBe(now+7*86400000);
    expect((await request('/v1/me','GET',undefined,token)).status).toBe(401);
    const login=await request('/v1/auth/email/login','POST',{email,password:'Passw0rd123'});
    expect(login.body.deleteAfter).toBe(scheduled.body.deleteAfter);
    expect((await request('/v1/account/deletion','DELETE',undefined,login.body.token)).body.cancelled).toBe(true);
    expect(service.purgeExpiredAccounts().deleted).toBe(0);
    expect(existsSync(objectPath)).toBe(true);
    now+=61000;
    expect((await request('/v1/account/delete-code','POST',undefined,login.body.token)).status).toBe(202);
    const second=await request('/v1/account','DELETE',{code:sent.at(-1)!.code},login.body.token);
    expect(second.status).toBe(200);
    now+=7*86400000-1;
    expect(service.purgeExpiredAccounts().deleted).toBe(0);
    now+=1;
    expect(service.purgeExpiredAccounts().deleted).toBe(1);
    expect(existsSync(objectPath)).toBe(false);
    expect((await request('/v1/auth/email/login','POST',{email,password:'Passw0rd123'})).status).toBe(401);
    expect((await request('/v1/me','GET',undefined,token)).status).toBe(401);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();rmSync(root,{recursive:true,force:true});}
});
