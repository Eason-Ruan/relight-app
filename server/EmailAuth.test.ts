import {expect,it} from 'vitest';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {CloudService} from './CloudService';
import {createCloudServer} from './http';

it('registers and verifies email, logs in, and revokes sessions after password reset',async()=>{
  const root=mkdtempSync(join(tmpdir(),'relight-email-'));
  const sent:{email:string;code:string;purpose:string}[]=[];
  let now=Date.now();
  const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),appleEnabled:false,
    verifyApple:async()=>{throw new Error('unexpected Apple login');},now:()=>now,
    email:{secret:'a-test-secret-of-more-than-thirty-two-characters',sendCode:async(email,code,purpose)=>{sent.push({email,code,purpose});}}});
  const server=createCloudServer(service);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const post=async(path:string,body:unknown)=>{
    const response=await fetch(base+'/v1/auth/email/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as any};
  };
  try{
    expect((await (await fetch(base+'/v1/config')).json()).auth).toEqual({apple:false,email:true});
    expect((await post('register',{email:' Test@Example.com ',password:'Passw0rd123',displayName:'小明'})).status).toBe(202);
    expect(sent).toHaveLength(1);
    expect(sent[0].email).toBe('test@example.com');
    expect((await post('register',{email:'test@example.com',password:'Passw0rd123',displayName:'小明'})).status).toBe(429);
    expect((await post('verify',{email:'test@example.com',code:'999999'})).status).toBe(401);
    const verified=await post('verify',{email:'test@example.com',code:sent[0].code});
    expect(verified.status).toBe(200);
    expect(verified.body.provider).toBe('email');
    const token=verified.body.token as string;
    const me=await fetch(base+'/v1/me',{headers:{Authorization:'Bearer '+token}});
    expect(me.status).toBe(200);
    expect((await me.json() as any).workspaceId).toBe(verified.body.workspaceId);
    expect((await post('login',{email:'test@example.com',password:'wrong'})).status).toBe(401);
    expect((await post('login',{email:'test@example.com',password:'Passw0rd123'})).status).toBe(200);
    now+=61000;
    expect((await post('request-reset',{email:'test@example.com'})).status).toBe(202);
    expect(sent[1].purpose).toBe('reset');
    expect((await post('reset',{email:'test@example.com',code:sent[1].code,newPassword:'N3wPassword'})).status).toBe(200);
    expect((await fetch(base+'/v1/me',{headers:{Authorization:'Bearer '+token}})).status).toBe(401);
    expect((await post('login',{email:'test@example.com',password:'Passw0rd123'})).status).toBe(401);
    expect((await post('login',{email:'test@example.com',password:'N3wPassword'})).status).toBe(200);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();rmSync(root,{recursive:true,force:true});}
});

it('verifies email before accepting a password and supports one-time code login',async()=>{
  const root=mkdtempSync(join(tmpdir(),'relight-email-steps-'));
  const sent:{email:string;code:string;purpose:string}[]=[];
  const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),appleEnabled:false,
    verifyApple:async()=>{throw new Error('unexpected Apple login');},
    email:{secret:'another-test-secret-of-more-than-thirty-two-characters',sendCode:async(email,code,purpose)=>{sent.push({email,code,purpose});}}});
  const server=createCloudServer(service);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const post=async(path:string,body:unknown)=>{
    const response=await fetch(base+'/v1/auth/email/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as any};
  };
  try{
    expect((await post('register-start',{email:'USER@example.com'})).status).toBe(202);
    expect(sent[0].purpose).toBe('register');
    expect(service.db.raw.prepare('SELECT count(*) n FROM users').get()!.n).toBe(0);
    expect((await post('register-verify',{email:'user@example.com',code:'999999'})).status).toBe(401);
    const verified=await post('register-verify',{email:'user@example.com',code:sent[0].code});
    expect(verified.status).toBe(200);
    expect(verified.body.registrationToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(service.db.raw.prepare('SELECT count(*) n FROM users').get()!.n).toBe(0);
    const input={email:'user@example.com',registrationToken:verified.body.registrationToken,displayName:'小明',password:'Passw0rd123'};
    expect((await post('register-complete',{...input,password:'weak'})).status).toBe(400);
    const completed=await post('register-complete',input);
    expect(completed.status).toBe(200);
    expect(completed.body.user.displayName).toBe('小明');
    expect((await post('register-complete',input)).status).toBe(401);
    expect((await post('login-code-start',{email:'nobody@example.com'})).status).toBe(202);
    expect(sent).toHaveLength(1);
    expect((await post('login-code-start',{email:'user@example.com'})).status).toBe(202);
    expect(sent[1].purpose).toBe('login');
    expect((await post('login-code-verify',{email:'user@example.com',code:'999999'})).status).toBe(401);
    const loggedIn=await post('login-code-verify',{email:'user@example.com',code:sent[1].code});
    expect(loggedIn.status).toBe(200);
    expect(loggedIn.body.user.userId).toBe(completed.body.user.userId);
    expect((await post('login-code-verify',{email:'user@example.com',code:sent[1].code})).status).toBe(401);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();rmSync(root,{recursive:true,force:true});}
});

it('enforces a 60-second resend cooldown and invalidates the previous code after resend',async()=>{
  const root=mkdtempSync(join(tmpdir(),'relight-email-resend-'));
  const sent:{email:string;code:string;purpose:string}[]=[];
  let now=Date.now();
  const service=new CloudService({databasePath:join(root,'db.sqlite'),objectsPath:join(root,'objects'),appleEnabled:false,
    verifyApple:async()=>{throw new Error('unexpected Apple login');},now:()=>now,
    email:{secret:'resend-test-secret-of-more-than-thirty-two-characters',sendCode:async(email,code,purpose)=>{sent.push({email,code,purpose});}}});
  const server=createCloudServer(service);await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
  const base='http://127.0.0.1:'+(server.address() as {port:number}).port;
  const post=async(path:string,body:unknown)=>{
    const response=await fetch(base+'/v1/auth/email/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    return {status:response.status,body:await response.json() as any};
  };
  try{
    const email='resend@example.com';
    const started=await post('register-start',{email});
    expect(started.status).toBe(202);
    expect(started.body.retryAfterSeconds).toBe(60);
    const oldCode=sent[0].code;

    const early=await post('resend',{email});
    expect(early.status).toBe(429);
    expect(early.body.error.message).toContain('60 秒');
    expect(sent).toHaveLength(1);

    now+=60000;
    const resent=await post('resend',{email});
    expect(resent.status).toBe(202);
    expect(resent.body.retryAfterSeconds).toBe(60);
    expect(sent).toHaveLength(2);
    expect(sent[1].code).not.toBe(oldCode);
    expect((await post('register-verify',{email,code:oldCode})).status).toBe(401);
    expect((await post('register-verify',{email,code:sent[1].code})).status).toBe(200);
  }finally{server.closeAllConnections();await new Promise<void>(resolve=>server.close(()=>resolve()));service.db.close();rmSync(root,{recursive:true,force:true});}
});
