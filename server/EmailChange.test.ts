import {describe,expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CloudDatabase} from './CloudDatabase';
import {EmailAuth} from './EmailAuth';
import {createSession,MAX_DEVICES} from './Sessions';

function setup(){
  const dir=mkdtempSync(join(tmpdir(),'relight-email-change-'));
  const db=new CloudDatabase(join(dir,'cloud.sqlite'));
  const sent:{email:string;code:string;purpose:string}[]=[];
  const auth=new EmailAuth(db,'x'.repeat(48),async(email,code,purpose)=>{sent.push({email,code,purpose});});
  const userId='user-1';
  db.raw.prepare('INSERT INTO users(user_id,apple_subject,created_at) VALUES(?,?,?)').run(userId,'email:'+userId,new Date().toISOString());
  db.raw.prepare('INSERT INTO email_accounts(email,user_id,password_hash,display_name) VALUES(?,?,?,?)').run('old@example.com',userId,'scrypt:00:00','Zyk');
  return {dir,db,auth,userId,sent,cleanup:()=>rmSync(dir,{recursive:true,force:true})};
}

describe('email change with yearly quota',()=>{
  it('verifies the new address with a code and records the change',async()=>{
    const {auth,userId,sent,cleanup}=setup();
    try{
      const started=await auth.startEmailChange(userId,{newEmail:'new@example.com'});
      expect(started.verificationRequired).toBe(true);
      expect(started.remaining).toBe(3);
      expect(sent.at(-1)).toMatchObject({email:'new@example.com',purpose:'change'});
      const code=sent.at(-1)!.code;
      const wrong=code==='000000'?'111111':'000000';
      expect(()=>auth.confirmEmailChange(userId,{newEmail:'new@example.com',code:wrong})).toThrowError();
      const done=auth.confirmEmailChange(userId,{newEmail:'new@example.com',code});
      expect(done.email).toBe('new@example.com');
      expect(done.used).toBe(1);
      expect(done.remaining).toBe(2);
      expect(auth.emailChangeStatus(userId).email).toBe('new@example.com');
    }finally{cleanup();}
  });

  it('allows at most three changes per rolling year',async()=>{
    const {db,auth,userId,cleanup}=setup();
    try{
      const now=Date.now();
      for(let i=0;i<3;i+=1){
        db.raw.prepare('INSERT INTO email_changes(user_id,old_email,new_email,changed_at) VALUES(?,?,?,?)').run(userId,`a${i}@example.com`,`b${i}@example.com`,now-i*1000);
      }
      expect(auth.emailChangeStatus(userId)).toMatchObject({used:3,remaining:0});
      await expect(auth.startEmailChange(userId,{newEmail:'fourth@example.com'})).rejects.toMatchObject({code:'RATE_LIMITED'});
    }finally{cleanup();}
  });

  it('rejects an address that already belongs to another account',async()=>{
    const {db,auth,userId,cleanup}=setup();
    try{
      db.raw.prepare('INSERT INTO users(user_id,apple_subject,created_at) VALUES(?,?,?)').run('user-2','email:user-2',new Date().toISOString());
      db.raw.prepare('INSERT INTO email_accounts(email,user_id,password_hash,display_name) VALUES(?,?,?,?)').run('taken@example.com','user-2','scrypt:00:00','Other');
      await expect(auth.startEmailChange(userId,{newEmail:'taken@example.com'})).rejects.toMatchObject({code:'INVALID_INPUT'});
    }finally{cleanup();}
  });
});

describe('two-device session limit',()=>{
  it('keeps only the two most recent devices',()=>{
    const {db,userId,cleanup}=setup();
    try{
      const now=Date.now();
      createSession(db,userId,'device-aaa',now-3000);
      createSession(db,userId,'device-bbb',now-2000);
      createSession(db,userId,'device-ccc',now-1000);
      const devices=(db.raw.prepare('SELECT DISTINCT device_id FROM sessions WHERE user_id=? ORDER BY device_id').all(userId) as {device_id:string}[]).map(r=>r.device_id);
      expect(devices).toHaveLength(MAX_DEVICES);
      expect(devices).not.toContain('device-aaa');
      expect(devices).toEqual(['device-bbb','device-ccc']);
    }finally{cleanup();}
  });

  it('does not drop other devices for the same device signing in again',()=>{
    const {db,userId,cleanup}=setup();
    try{
      const now=Date.now();
      createSession(db,userId,'device-aaa',now-3000);
      createSession(db,userId,'device-bbb',now-2000);
      createSession(db,userId,'device-bbb',now-1000);
      const devices=(db.raw.prepare('SELECT DISTINCT device_id FROM sessions WHERE user_id=?').all(userId) as {device_id:string}[]).map(r=>r.device_id);
      expect(devices.sort()).toEqual(['device-aaa','device-bbb']);
    }finally{cleanup();}
  });
});

describe('HTTP endpoints for email change', () => {
  it('registers, changes email with a code and remembers the yearly quota', async () => {
    const {CloudService} = await import('./CloudService');
    const {createCloudServer} = await import('./http');
    const dir = mkdtempSync(join(tmpdir(), 'relight-email-http-'));
    const sent: { email: string; code: string; purpose: string }[] = [];
    const service = new CloudService({
      databasePath: join(dir, 'cloud.sqlite'),
      objectsPath: join(dir, 'objects'),
      verifyApple: async () => ({ sub: 'unused' }),
      email: { secret: 'y'.repeat(48), sendCode: async (email, code, purpose) => { sent.push({ email, code, purpose }); } },
    });
    const http = createCloudServer(service);
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const base = 'http://127.0.0.1:' + (http.address() as { port: number }).port;
    const post = (path: string, body: unknown, token?: string) =>
      fetch(base + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify(body),
      });
    try {
      const email = 'first@example.com';
      expect((await post('/v1/auth/email/register-start', { email })).status).toBe(202);
      const registerCode = sent.at(-1)!.code;
      const verify = await (await post('/v1/auth/email/register-verify', { email, code: registerCode })).json() as { registrationToken: string };
      const complete = await post('/v1/auth/email/register-complete', {
        email, registrationToken: verify.registrationToken, displayName: 'Zyk', password: 'abcd1234', deviceId: 'device-aaa',
      });
      expect(complete.status).toBe(200);
      const credential = await complete.json() as { token: string };
      const status = await (await fetch(base + '/v1/account/email', { headers: { authorization: 'Bearer ' + credential.token } })).json();
      expect(status).toMatchObject({ email, limit: 3, used: 0, remaining: 3 });

      const next = 'second@example.com';
      expect((await post('/v1/account/email/start', { newEmail: next }, credential.token)).status).toBe(202);
      const changeCode = sent.at(-1)!.code;
      const changed = await (await post('/v1/account/email/verify', { newEmail: next, code: changeCode }, credential.token)).json();
      expect(changed).toMatchObject({ email: next, used: 1, remaining: 2 });

      const newLogin = await post('/v1/auth/email/login', { email: next, password: 'abcd1234', deviceId: 'device-aaa' });
      expect(newLogin.status).toBe(200);
      const oldLogin = await post('/v1/auth/email/login', { email, password: 'abcd1234', deviceId: 'device-aaa' });
      expect(oldLogin.status).toBe(401);
    } finally {
      http.closeAllConnections();
      await new Promise<void>((resolve) => http.close(() => resolve()));
      service.db.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
