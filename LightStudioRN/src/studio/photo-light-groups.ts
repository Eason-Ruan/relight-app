import AsyncStorage from '@react-native-async-storage/async-storage';

export type PhotoLight = { id: string; kind: 'area' | 'point' | 'spot'; u: number; v: number; zPreview: number; intensity: number; rgb: readonly [number, number, number] };
export type PhotoLightGroup = { id: string; name: string; createdAt: string; lights: PhotoLight[] };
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

export async function listPhotoLightGroups(workspaceId: string): Promise<PhotoLightGroup[]> {
  const raw = await AsyncStorage.getItem(key(workspaceId));
  if (!raw) return builtIns;
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) return builtIns;
  return [...value.filter((entry): entry is PhotoLightGroup => Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.name === 'string' && Array.isArray(entry.lights))), ...builtIns];
}

export async function savePhotoLightGroup(workspaceId: string, name: string, lights: PhotoLight[]): Promise<PhotoLightGroup> {
  const current = await listPhotoLightGroups(workspaceId);
  const group = { id: `group-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`, name: name.trim(), createdAt: new Date().toISOString(), lights: lights.map((light) => ({ ...light, rgb: [...light.rgb] as PhotoLight['rgb'] })) };
  await AsyncStorage.setItem(key(workspaceId), JSON.stringify([group, ...current.filter((entry) => !entry.id.startsWith('builtin-'))]));
  return group;
}
