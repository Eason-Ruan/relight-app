import {describe,expect,it} from 'vitest';
import {generateKeyPairSync,sign} from 'node:crypto';
import {appleVerifier} from './AppleIdentity';
const pair=generateKeyPairSync('rsa',{modulusLength:2048});
const key={...pair.publicKey.export({format:'jwk'}),kid:'test-key',alg:'RS256',use:'sig'};
const time=Date.parse('2026-11-05T03:00:00.000Z'),now=Math.floor(time/1000);
function token(claims:Record<string,unknown>={},header:Record<string,unknown>={}){
  const head=Buffer.from(JSON.stringify({alg:'RS256',kid:'test-key',...header})).toString('base64url');
  const body=Buffer.from(JSON.stringify({iss:'https://appleid.apple.com',aud:'com.easonruan.relightapp',sub:'apple-subject',iat:now,exp:now+300,nonce:'nonce',...claims})).toString('base64url');
  return head+'.'+body+'.'+sign('RSA-SHA256',Buffer.from(head+'.'+body),pair.privateKey).toString('base64url');
}
describe('real RS256 verification with locally generated keys (not live Apple login)',()=>{
  const verify=appleVerifier('com.easonruan.relightapp',{keys:async()=>[key],now:()=>time});
  it('verifies signature, audience, issuer, nonce and lifetime',async()=>{
    expect(await verify(token(),'nonce')).toEqual({sub:'apple-subject'});
  });
  it.each([{aud:'other.app'},{iss:'https://attacker.example'},{nonce:'other'},{exp:now-1},{iat:now+600},{sub:''}])('rejects invalid signed claims %j',async claims=>{
    await expect(verify(token(claims),'nonce')).rejects.toMatchObject({code:'UNAUTHENTICATED'});
  });
  it('rejects unsigned, changed or unknown-key tokens',async()=>{
    for(const value of [token({}, {alg:'none'}),token({}, {kid:'unknown'}),token().slice(0,-10)+'tampered']){
      await expect(verify(value,'nonce')).rejects.toMatchObject({code:'UNAUTHENTICATED'});
    }
  });
});
