import {createHash,createHmac,randomBytes,randomInt,randomUUID,scryptSync,timingSafeEqual} from 'node:crypto';
import {CloudDatabase} from './CloudDatabase';
import {createSession} from './Sessions';
import {BusinessError} from '../src/core/models/errors';
import type {CloudCredential} from '../src/features/cloud/models/contracts';

type CodePurpose='register'|'login'|'reset'|'delete'|'change';
type Purpose=CodePurpose|'signup';
type CodeRow={code_hash:string;password_hash:string|null;display_name:string|null;expires_at:number;not_before:number;attempts:number};
type AccountRow={user_id:string;password_hash:string;display_name:string};
const emailPattern=/^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;
const passwordPattern=/^(?=.*[A-Za-z])(?=.*\d).{8,128}$/;

export class EmailAuth{
  private readonly issuing=new Set<string>();
  constructor(private readonly db:CloudDatabase,private readonly secret:string,private readonly sendCode:(email:string,code:string,purpose:CodePurpose)=>Promise<void>,private readonly now:()=>number=Date.now){
    if(secret.length<32)throw new Error('EMAIL_CODE_SECRET must have at least 32 characters.');
  }
  private email(value:unknown){
    if(typeof value!=='string'||!emailPattern.test(value.trim())||value.length>255)throw new BusinessError('INVALID_INPUT','请输入有效的邮箱地址。');
    return value.trim().toLowerCase();
  }
  private password(value:unknown){
    if(typeof value!=='string'||!passwordPattern.test(value))throw new BusinessError('INVALID_INPUT','密码需要 8–128 位，并同时包含字母和数字。');
    return value;
  }
  private hashPassword(password:string){const salt=randomBytes(16).toString('hex');return `scrypt:${salt}:${scryptSync(password,salt,64).toString('hex')}`;}
  private matches(password:string,stored:string){
    const [algorithm,salt,hex]=stored.split(':');
    if(algorithm!=='scrypt'||!salt||!hex||hex.length!==128)return false;
    const expected=Buffer.from(hex,'hex'),actual=scryptSync(password,salt,expected.length);
    return timingSafeEqual(expected,actual);
  }
  private codeHash(email:string,purpose:Purpose,code:string){return createHmac('sha256',this.secret).update(`${purpose}:${email}:${code}`).digest('hex');}
  private session(userId:string,displayName:string,deviceId?:string):CloudCredential{
    const {token,expiresAt}=createSession(this.db,userId,deviceId,this.now());
    const pending=this.db.raw.prepare('SELECT delete_after FROM account_deletions WHERE user_id=?').get(userId) as {delete_after:number}|undefined;
    const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
    return {user:{userId,displayName},workspaceId:'account-'+userId,token,expiresAt,provider:'email',email:account?.email,...(pending?{deleteAfter:new Date(pending.delete_after).toISOString()}:{})};
  }
  private device(input:unknown){
    const value=(input as Record<string,unknown>|undefined)?.deviceId;
    return typeof value==='string'&&/^[-_A-Za-z0-9]{8,64}$/.test(value)?value:undefined;
  }
  private async issue(email:string,purpose:CodePurpose,passwordHash?:string,displayName?:string){
    const key=`${purpose}:${email}`;
    if(this.issuing.has(key))throw new BusinessError('RATE_LIMITED','验证码正在发送，请稍后再试。');
    this.issuing.add(key);
    try{
      const requestedAt=this.now();
      const current=this.db.raw.prepare('SELECT code_hash,not_before FROM email_codes WHERE email=? AND purpose=?').get(email,purpose) as Pick<CodeRow,'code_hash'|'not_before'>|undefined;
      if(current&&current.not_before>requestedAt){
        const seconds=Math.max(1,Math.ceil((current.not_before-requestedAt)/1000));
        throw new BusinessError('RATE_LIMITED',`请在 ${seconds} 秒后重新获取验证码。`);
      }
      let code:string,hash:string;
      do{
        code=String(randomInt(0,1000000)).padStart(6,'0');
        hash=this.codeHash(email,purpose,code);
      }while(hash===current?.code_hash);
      try{await this.sendCode(email,code,purpose);}
      catch{throw new BusinessError('NETWORK_FAILURE','验证码发送失败，请稍后重试。');}
      const sentAt=this.now();
      this.db.raw.prepare(`INSERT INTO email_codes(email,purpose,code_hash,password_hash,display_name,expires_at,not_before,attempts)
        VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,password_hash=excluded.password_hash,
        display_name=excluded.display_name,expires_at=excluded.expires_at,not_before=excluded.not_before,attempts=0`).run(email,purpose,hash,passwordHash??null,displayName??null,sentAt+10*60000,sentAt+60000);
      return {verificationRequired:true,email,retryAfterSeconds:60};
    }finally{this.issuing.delete(key);}
  }
  async register(input:unknown){
    const p=input as Record<string,unknown>;
    if(!p||typeof p!=='object')throw new BusinessError('INVALID_INPUT','注册信息不完整。');
    const email=this.email(p.email),password=this.password(p.password),displayName=typeof p.displayName==='string'?p.displayName.trim():'';
    if(!displayName||displayName.length>40)throw new BusinessError('INVALID_INPUT','昵称需要 1–40 个字符。');
    if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已注册，请直接登录。');
    return this.issue(email,'register',this.hashPassword(password),displayName);
  }
  async startRegistration(input:unknown){
    const email=this.email((input as Record<string,unknown>)?.email);
    if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已注册，请直接登录。');
    return this.issue(email,'register');
  }
  async resend(input:unknown){
    const email=this.email((input as Record<string,unknown>)?.email);
    const pending=this.db.raw.prepare('SELECT password_hash,display_name FROM email_codes WHERE email=? AND purpose=?').get(email,'register') as CodeRow|undefined;
    if(!pending)throw new BusinessError('INVALID_INPUT','请先填写注册信息。');
    return this.issue(email,'register',pending.password_hash??undefined,pending.display_name??undefined);
  }
  private consume(email:string,purpose:Purpose,code:unknown){
    if(typeof code!=='string'||!/^\d{6}$/.test(code))throw new BusinessError('INVALID_INPUT','请输入 6 位验证码。');
    const row=this.db.raw.prepare('SELECT * FROM email_codes WHERE email=? AND purpose=?').get(email,purpose) as CodeRow|undefined;
    if(!row||row.expires_at<this.now()||row.attempts>=5)throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
    this.db.raw.prepare('UPDATE email_codes SET attempts=attempts+1 WHERE email=? AND purpose=?').run(email,purpose);
    const expected=Buffer.from(row.code_hash,'hex'),actual=Buffer.from(this.codeHash(email,purpose,code),'hex');
    if(!timingSafeEqual(expected,actual))throw new BusinessError('UNAUTHENTICATED','验证码不正确。');
    return row;
  }
  verifyRegistration(input:unknown){
    const p=input as Record<string,unknown>,email=this.email(p?.email);
    const row=this.consume(email,'register',p?.code);
    const registrationToken=randomBytes(32).toString('base64url'),hash=this.codeHash(email,'signup',registrationToken),expires=this.now()+10*60000;
    this.db.transaction(()=>{
      if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已注册，请直接登录。');
      if(this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'register',row.code_hash).changes!==1)
        throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      this.db.raw.prepare(`INSERT INTO email_codes(email,purpose,code_hash,password_hash,display_name,expires_at,not_before,attempts)
        VALUES(?,?,?,?,?,?,?,0) ON CONFLICT(email,purpose) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at,attempts=0`)
        .run(email,'signup',hash,null,null,expires,0);
    });
    return {email,registrationToken,expiresAt:new Date(expires).toISOString()};
  }
  completeRegistration(input:unknown):CloudCredential{
    const p=input as Record<string,unknown>,email=this.email(p?.email),password=this.password(p?.password);
    const displayName=typeof p?.displayName==='string'?p.displayName.trim():'';
    if(!displayName||displayName.length>40)throw new BusinessError('INVALID_INPUT','昵称需要 1–40 个字符。');
    const token=p?.registrationToken;
    if(typeof token!=='string'||!/^[-_A-Za-z0-9]{43}$/.test(token))throw new BusinessError('UNAUTHENTICATED','邮箱验证已失效，请重新验证。');
    const hash=this.codeHash(email,'signup',token),passwordHash=this.hashPassword(password);
    return this.db.transaction(()=>{
      const row=this.db.raw.prepare('SELECT code_hash,expires_at FROM email_codes WHERE email=? AND purpose=?').get(email,'signup') as Pick<CodeRow,'code_hash'|'expires_at'>|undefined;
      if(!row||row.expires_at<this.now()||!timingSafeEqual(Buffer.from(row.code_hash,'hex'),Buffer.from(hash,'hex')))
        throw new BusinessError('UNAUTHENTICATED','邮箱验证已失效，请重新验证。');
      if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已注册，请直接登录。');
      if(this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'signup',hash).changes!==1)
        throw new BusinessError('UNAUTHENTICATED','邮箱验证已失效，请重新验证。');
      const userId=randomUUID();
      this.db.raw.prepare('INSERT INTO users(user_id,apple_subject,created_at) VALUES(?,?,?)').run(userId,'email:'+userId,new Date(this.now()).toISOString());
      this.db.raw.prepare('INSERT INTO email_accounts(email,user_id,password_hash,display_name) VALUES(?,?,?,?)').run(email,userId,passwordHash,displayName);
      return this.session(userId,displayName,this.device(input));
    });
  }
  async requestLoginCode(input:unknown){
    const email=this.email((input as Record<string,unknown>)?.email);
    if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))await this.issue(email,'login');
    return {accepted:true,email};
  }
  loginWithCode(input:unknown):CloudCredential{
    const p=input as Record<string,unknown>,email=this.email(p?.email);
    const row=this.consume(email,'login',p?.code);
    return this.db.transaction(()=>{
      const account=this.db.raw.prepare('SELECT * FROM email_accounts WHERE email=?').get(email) as AccountRow|undefined;
      if(!account||this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'login',row.code_hash).changes!==1)
        throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      return this.session(account.user_id,account.display_name,this.device(input));
    });
  }
  verify(input:unknown):CloudCredential{
    const p=input as Record<string,unknown>,email=this.email(p?.email);
    const row=this.consume(email,'register',p?.code);
    return this.db.transaction(()=>{
      if(!row.password_hash||!row.display_name)throw new BusinessError('INVALID_INPUT','注册信息不完整，请重新注册。');
      if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已注册，请直接登录。');
      if(this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'register',row.code_hash).changes!==1)throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      const userId=randomUUID();
      // Existing schema requires an Apple subject; this reserved value cannot be a real Apple subject.
      this.db.raw.prepare('INSERT INTO users(user_id,apple_subject,created_at) VALUES(?,?,?)').run(userId,'email:'+userId,new Date(this.now()).toISOString());
      this.db.raw.prepare('INSERT INTO email_accounts(email,user_id,password_hash,display_name) VALUES(?,?,?,?)').run(email,userId,row.password_hash,row.display_name);
      return this.session(userId,row.display_name,this.device(input));
    });
  }
  login(input:unknown):CloudCredential{
    const p=input as Record<string,unknown>,email=this.email(p?.email),password=p?.password;
    if(typeof password!=='string')throw new BusinessError('INVALID_INPUT','请输入密码。');
    const account=this.db.raw.prepare('SELECT * FROM email_accounts WHERE email=?').get(email) as AccountRow|undefined;
    if(!account||!this.matches(password,account.password_hash))throw new BusinessError('UNAUTHENTICATED','邮箱或密码不正确。');
    return this.db.transaction(()=>this.session(account.user_id,account.display_name,this.device(input)));
  }
  /** 一年内最多更换 3 次邮箱（滚动 365 天）。 */
  private changeWindowStart(){return this.now()-365*86400000;}
  emailChangeStatus(userId:string){
    const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
    const used=(this.db.raw.prepare('SELECT COUNT(*) AS n FROM email_changes WHERE user_id=? AND changed_at>=?').get(userId,this.changeWindowStart()) as {n:number}).n;
    return {email:account?.email??'',limit:3,used,remaining:Math.max(0,3-used)};
  }
  private assertChangeQuota(userId:string){
    const {remaining}=this.emailChangeStatus(userId);
    if(remaining<=0)throw new BusinessError('RATE_LIMITED','邮箱一年最多更换 3 次，请明年再试。');
  }
  async startEmailChange(userId:string,input:unknown){
    const email=this.email((input as Record<string,unknown>)?.newEmail);
    const current=this.emailChangeStatus(userId).email;
    if(!current)throw new BusinessError('INVALID_INPUT','该账号尚未设置邮箱。');
    if(current===email)throw new BusinessError('INVALID_INPUT','新邮箱与当前邮箱相同。');
    if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已被使用。');
    this.assertChangeQuota(userId);
    await this.issue(email,'change');
    return {verificationRequired:true,...this.emailChangeStatus(userId),email};
  }
  confirmEmailChange(userId:string,input:unknown){
    const p=input as Record<string,unknown>,email=this.email(p?.newEmail);
    const row=this.consume(email,'change',p?.code);
    return this.db.transaction(()=>{
      this.assertChangeQuota(userId);
      const current=this.emailChangeStatus(userId).email;
      if(!current)throw new BusinessError('INVALID_INPUT','该账号尚未设置邮箱。');
      if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))throw new BusinessError('INVALID_INPUT','此邮箱已被使用。');
      if(this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'change',row.code_hash).changes!==1)
        throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      this.db.raw.prepare('UPDATE email_accounts SET email=? WHERE user_id=?').run(email,userId);
      this.db.raw.prepare('INSERT INTO email_changes(user_id,old_email,new_email,changed_at) VALUES(?,?,?,?)').run(userId,current,email,this.now());
      return {...this.emailChangeStatus(userId),email};
    });
  }
  async requestReset(input:unknown){
    const email=this.email((input as Record<string,unknown>)?.email);
    if(this.db.raw.prepare('SELECT 1 FROM email_accounts WHERE email=?').get(email))await this.issue(email,'reset');
    return {accepted:true};
  }
  reset(input:unknown){
    const p=input as Record<string,unknown>,email=this.email(p?.email),password=this.password(p?.newPassword);
    const hash=this.hashPassword(password);
    const row=this.consume(email,'reset',p?.code);
    this.db.transaction(()=>{
      const account=this.db.raw.prepare('SELECT user_id FROM email_accounts WHERE email=?').get(email) as {user_id:string}|undefined;
      if(!account)throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      if(this.db.raw.prepare('DELETE FROM email_codes WHERE email=? AND purpose=? AND code_hash=?').run(email,'reset',row.code_hash).changes!==1)throw new BusinessError('UNAUTHENTICATED','验证码已失效，请重新获取。');
      this.db.raw.prepare('UPDATE email_accounts SET password_hash=? WHERE email=?').run(hash,email);
      this.db.raw.prepare('DELETE FROM sessions WHERE user_id=?').run(account.user_id);
    });
    return {passwordChanged:true};
  }
  async requestDeletion(userId:string){
    const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
    if(!account)throw new BusinessError('UNSUPPORTED_CAPABILITY','当前账号暂不支持邮箱验证注销。');
    await this.issue(account.email,'delete');
    return {accepted:true};
  }
  confirmDeletion(userId:string,code:unknown){
    const account=this.db.raw.prepare('SELECT email FROM email_accounts WHERE user_id=?').get(userId) as {email:string}|undefined;
    if(!account)throw new BusinessError('UNSUPPORTED_CAPABILITY','当前账号暂不支持邮箱验证注销。');
    this.consume(account.email,'delete',code);
  }
}
