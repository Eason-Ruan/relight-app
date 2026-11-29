import * as SecureStore from 'expo-secure-store';
import * as Crypto from 'expo-crypto';
import {fetch as expoFetch} from 'expo/fetch';
import {localServices} from './localServices';
import {AccountService,type AppleLogin} from '../cloud/AccountService';
import {CloudSyncService} from '../cloud/CloudSyncService';
import {CloudCommunityRepository} from '../cloud/CloudCommunityRepository';
async function initialize(apple?:AppleLogin,developmentSimulator=false){
  const guest=await localServices();
  // 没有配置环境变量时回落到线上服务，保证刚克隆仓库的人也能直接注册/登录。
  const url=(process.env.EXPO_PUBLIC_API_URL?.trim()||'https://8.138.39.187');
  if(!url)return {guest,auth:null};
  const key='relight.session.'+await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,url);
  const options={keychainAccessible:SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,keychainService:'relight.account.v1'};
  // 每台设备一个稳定 ID，用于「一个账号最多两台设备同时在线」。
  const deviceKey='relight.device.v1';
  // Unsigned iOS simulator builds cannot access Keychain. Keep credentials in
  // memory only for the development simulator; real devices still use SecureStore.
  let deviceId:string;
  if(developmentSimulator){
    deviceId=guest.workspace.workspaceId;
  }else{
    let storedDeviceId=await SecureStore.getItemAsync(deviceKey);
    if(!storedDeviceId){storedDeviceId=Crypto.randomUUID();await SecureStore.setItemAsync(deviceKey,storedDeviceId);}
    deviceId=storedDeviceId;
  }
  let temporarySession:string|null=null;
  const auth=new AccountService({guest,url,http:expoFetch as typeof fetch,allowLocalHttp:__DEV__,deviceId,vault:{
    read:()=>developmentSimulator?Promise.resolve(temporarySession):SecureStore.getItemAsync(key,options),
    write:value=>{if(developmentSimulator){temporarySession=value;return Promise.resolve();}return SecureStore.setItemAsync(key,value,options);},
    clear:()=>{if(developmentSimulator){temporarySession=null;return Promise.resolve();}return SecureStore.deleteItemAsync(key,options);},
  },apple});
  return {guest,auth};
}
export function createApplicationServices(apple?:AppleLogin,developmentSimulator=false){
  let pending:ReturnType<typeof initialize>|undefined;
  return ()=>{
    pending??=initialize(apple,developmentSimulator).catch(error=>{pending=undefined;throw error;});
    return pending;
  };
}
export const applicationServices=createApplicationServices();
export function accountCloudServices(auth:AccountService){
  const lease=auth.lease(),client=auth.client(),store=auth.store;
  return {sync:new CloudSyncService(store,client,()=>lease.assertCurrent()),community:new CloudCommunityRepository(client,store.presets),client};
}
