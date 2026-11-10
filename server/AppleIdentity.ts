import {createPublicKey,verify} from 'node:crypto';
type JsonWebKey=import('node:crypto').webcrypto.JsonWebKey & {kid?:string;use?:string};
import {BusinessError} from '../src/core/models/errors';
import {requireInput} from '../src/core/models/validation';
export interface AppleIdentity{sub:string}
export type AppleVerifier=(identityToken:string,nonce:string)=>Promise<AppleIdentity>;
export function appleVerifier(audience:string,options:{keys?:()=>Promise<readonly JsonWebKey[]>;now?:()=>number}={}):AppleVerifier{
  let cached:readonly JsonWebKey[]=[];let expires=0;
  const now=options.now??Date.now;
  async function keys(refresh=false){
    if(options.keys)return options.keys();
    if(!refresh&&now()<expires)return cached;
    const response=await fetch('https://appleid.apple.com/auth/keys',{signal:AbortSignal.timeout(10000),redirect:'error'});
    if(!response.ok)throw new BusinessError('NETWORK_FAILURE','Apple identity keys unavailable.');
    const body=await response.json() as {keys:JsonWebKey[]};requireInput(Array.isArray(body.keys),'apple.keys');
    cached=body.keys;expires=now()+3600000;return cached;
  }
  return async(token,nonce)=>{
    try{
      requireInput(audience.length>0&&token.length<=16384,'apple.token');
      const parts=token.split('.');requireInput(parts.length===3,'apple.token');
      const header=JSON.parse(Buffer.from(parts[0],'base64url').toString()),claims=JSON.parse(Buffer.from(parts[1],'base64url').toString());
      requireInput(header.alg==='RS256'&&typeof header.kid==='string','apple.header');
      let key=(await keys()).find(k=>k.kid===header.kid&&k.kty==='RSA'&&k.alg==='RS256'&&k.use==='sig');
      if(!key)key=(await keys(true)).find(k=>k.kid===header.kid&&k.kty==='RSA'&&k.alg==='RS256'&&k.use==='sig');
      requireInput(key&&verify('RSA-SHA256',Buffer.from(parts[0]+'.'+parts[1]),createPublicKey({key,format:'jwk'}),Buffer.from(parts[2],'base64url')),'apple.signature');
      const seconds=Math.floor(now()/1000);
      requireInput(claims.iss==='https://appleid.apple.com'&&claims.aud===audience&&claims.nonce===nonce,'apple.claims');
      requireInput(Number.isFinite(claims.exp)&&claims.exp>seconds&&Number.isFinite(claims.iat)&&claims.iat<=seconds+60&&claims.iat>=seconds-600,'apple.expiry');
      requireInput(typeof claims.sub==='string'&&claims.sub.length>0&&claims.sub.length<=256,'apple.subject');
      return {sub:claims.sub};
    }catch(error){
      if(error instanceof BusinessError&&error.code==='NETWORK_FAILURE')throw error;
      throw new BusinessError('UNAUTHENTICATED','Apple 登录验证失败。');
    }
  };
}
