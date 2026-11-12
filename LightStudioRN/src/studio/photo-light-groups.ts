import AsyncStorage from '@react-native-async-storage/async-storage';

import type {LocalStore,PhotoLight,PhotoLightGroup} from '@relight/mobile';
export type {PhotoLight,PhotoLightGroup} from '@relight/mobile';
const key = (workspaceId: string) => `lightstudio.photo-light-groups.v1.${workspaceId}`;
const builtIns: PhotoLightGroup[] = [
  { id: 'builtin-three-point', name: '三点人像', createdAt: '', lights: [
    { id: 'key-area', kind: 'area', u: 0.23, v: 0.25, zPreview: 1, intensity: 0.8, rgb: [1, 0.78, 0.57] },
    { id: 'fill-area', kind: 'area', u: 0.76, v: 0.38, zPreview: 1.3, intensity: 0.42, rgb: [1, 1, 1] },
    { id: 'rim-spot', kind: 'spot', u: 0.77, v: 0.15, zPreview: 1.1, intensity: 0.58, rgb: [0.67, 0.8, 1] },
  ] },
  { id: 'builtin-warm-talk', name: '暖光口播', createdAt: '', lights: [
    { id: 'key-area', kind: 'area', u: 0.3, v: 0.28, zPreview: 1, intensity: 0.7, rgb: [1, 0.73, 0.49] },
    { id: 'fill-point', kind: 'point', u: 0.75, v: 0.45, zPreview: 1.4, intensity: 0.3, rgb: [1, 0.9, 0.72] },
  ] },
];

export async function listPhotoLightGroups(store: LocalStore): Promise<PhotoLightGroup[]> {
  // Import the old frontend library without deleting its recoverable AsyncStorage copy.
  const raw=await AsyncStorage.getItem(key(store.workspace.workspaceId));
  if(raw){
    const value:unknown=JSON.parse(raw);
    if(Array.isArray(value))for(const item of value){
      if(item&&typeof item==='object'&&typeof item.id==='string'&&!item.id.startsWith('builtin-'))
        await store.photoGroups.save(item.name,item.lights,{id:item.id,createdAt:item.createdAt});
    }
  }
  return [...await store.photoGroups.list(),...builtIns];
}
export async function savePhotoLightGroup(store:LocalStore,name:string,lights:PhotoLight[]):Promise<PhotoLightGroup>{
  return store.photoGroups.save(name,lights);
}
