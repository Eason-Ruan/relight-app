import * as SecureStore from 'expo-secure-store';
import * as Apple from 'expo-apple-authentication';
import * as Crypto from 'expo-crypto';
import {BusinessError} from '../../core/models/errors';
import {localServices} from './localServices';
import {AccountService} from '../cloud/AccountService';
import {CloudSyncService} from '../cloud/CloudSyncService';
import {CloudCommunityRepository} from '../cloud/CloudCommunityRepository';
let pending:ReturnType<typeof initialize>|undefined;
async function initialize(){
  const guest=await localServices(),url=process.env.EXPO_PUBLIC_API_URL;
  if(!url)return {guest,auth:null};
  const key='relight.session.'+await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,url);
  const options={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,keychainService:'relight.account.v1'};
  const auth=new AccountService({guest,url,allowLocalHttp:__DEV__,vault:{
    read:()=>SecureStore.getItemAsync(key,options),
    write:value=>SecureStore.setItemAsync(key,value,options),
    clear:()=>SecureStore.deleteItemAsync(key,options),
  },apple:{identity:async(nonce,state)=>{
    if(!await Apple.isAvailableAsync())throw new BusinessError('UNSUPPORTED_CAPABILITY','当前设备不支持 Apple 登录。');
    const result=await Apple.signInAsync({nonce,state,requestedScopes:[]});
    if(!result.identityToken)throw new BusinessError('UNAUTHENTICATED','Apple 未返回身份信息。');
    return {identityToken:result.identityToken,state:result.state};
  }}});
  Apple.addRevokeListener(()=>{void auth.signOut().catch(()=>undefined);});
  return {guest,auth};
}
export function applicationServices(){pending??=initialize().catch(e=>{pending=undefined;throw e;});return pending;}
export function accountCloudServices(auth:AccountService){
  const lease=auth.lease(),client=auth.client(),store=auth.store;
  return {sync:new CloudSyncService(store,client,()=>lease.assertCurrent()),community:new CloudCommunityRepository(client,store.presets),client};
}
