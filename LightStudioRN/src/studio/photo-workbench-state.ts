import type {TemplatePlacement} from '@relight/mobile';
import type {PhotoLight} from './photo-light-groups';

export type WorkbenchBaseline = {
  lights: PhotoLight[];
  selectedId: string | null;
  dirty: boolean;
};
export type LightTransaction = {
  kind: 'new' | 'edit' | 'group';
  baseline: WorkbenchBaseline;
  lightId?: string;
};
export const enabledLightCount = (lights: readonly PhotoLight[]) => lights.filter(light => light.enabled !== false).length;
export function copyPhotoLights(lights: readonly PhotoLight[]): PhotoLight[] {
  return lights.map(light => ({...light, rgb: [...light.rgb], ...(light.orientationQuat ? {orientationQuat: [...light.orientationQuat]} : {})}));
}
export function rollbackLightTransaction(current: readonly PhotoLight[], transaction: LightTransaction): WorkbenchBaseline {
  const {baseline} = transaction;
  if (transaction.kind !== 'edit') return {...baseline, lights: copyPhotoLights(baseline.lights)};
  const original = baseline.lights.find(light => light.id === transaction.lightId);
  const otherChanged = JSON.stringify(current.filter(light => light.id !== transaction.lightId)) !== JSON.stringify(baseline.lights.filter(light => light.id !== transaction.lightId));
  return {...baseline, dirty: baseline.dirty || otherChanged, lights: current.map(light => light.id === transaction.lightId && original ? copyPhotoLights([original])[0] : light)};
}
/** Group trial always derives from the pre-trial scene. Legacy replacement groups retain every lamp for explicit enabled selection. */
export function trialPhotoGroup(baseline: readonly PhotoLight[], group: readonly PhotoLight[], mode: 'replace' | 'append', nonce: string): PhotoLight[] {
  const additions = copyPhotoLights(group).map((light, index) => ({...light, id: `photo-${nonce}-${index}`}));
  const result = mode === 'replace' ? additions : [...copyPhotoLights(baseline), ...additions];
  if (result.length > 128) throw new Error('最多保留 128 盏灯，请先移除部分灯光');
  if (mode === 'append' && enabledLightCount(result) > 8) throw new Error('最多同时启用 8 盏灯，请先关闭其他灯光或选择替换');
  return result;
}
/** UI height grows upward; image UV v grows downward. */
export const photoHeight = (v: number) => 1 - v;
export const photoVFromHeight = (height: number) => 1 - height;

let trialSequence = 0;
export function nextPhotoTrialId(): string {return `${Date.now()}-${++trialSequence}`;}

export type PhotoLightingState = {lights: readonly PhotoLight[]; ambientExposure?: number;templatePlacements?:readonly TemplatePlacement[];sourcePresetRevisionId?:string};
const canonicalNumber = (value: number) => Math.round(value * 1_000_000) / 1_000_000;
function canonicalPhotoLight(light: PhotoLight) {
  const orientation = light.orientationQuat ?? [0, 0, 0, 1];
  const direction = [...orientation].reverse().find(value => Math.abs(value) > 1e-8) ?? 1;
  return {
    id: light.id, kind: light.kind, enabled: light.enabled !== false,
    position: [light.u, light.v, light.zPreview].map(canonicalNumber),
    orientation: orientation.map(value => canonicalNumber(direction < 0 ? -value : value)),
    intensity: canonicalNumber(light.intensity),
    aimTarget:light.aimTarget?[light.aimTarget.x,light.aimTarget.y,light.aimTarget.z].map(canonicalNumber):undefined,
    color: light.colorTemperatureK === undefined ? light.rgb.map(canonicalNumber) : canonicalNumber(light.colorTemperatureK),
    ...(light.kind === 'area' ? {
      width: canonicalNumber(light.areaWidth ?? (light.areaSize === undefined ? .3 : Math.max(.02, light.areaSize))),
      height: canonicalNumber(light.areaHeight ?? (light.areaSize === undefined ? .2 : Math.max(.02, light.areaSize))),
    } : {}),
    ...(light.kind === 'spot' ? {cone: canonicalNumber(light.coneAngleDeg ?? 45)} : {}),
    ...(light.kind !== 'point' ? {softness: canonicalNumber(light.softness ?? .5)} : {}),
  };
}
/** Compare committed photo intent, independent of preview mode, object key order, and native float noise. */
export function samePhotoLighting(a: PhotoLightingState, b: PhotoLightingState): boolean {
  const placementFingerprint=(items:readonly TemplatePlacement[]|undefined)=>JSON.stringify((items??[]).map(item=>({
    presetRevisionId:item.presetRevisionId,lightIds:item.lightIds,sourceLightIds:item.sourceLightIds,
    cylinder:{space:item.cylinder.space,center:[item.cylinder.center.x,item.cylinder.center.y,item.cylinder.center.z].map(canonicalNumber),diameter:canonicalNumber(item.cylinder.diameter),height:canonicalNumber(item.cylinder.height),yaw:canonicalNumber(item.cylinder.yaw)},
  })));
  return canonicalNumber(a.ambientExposure ?? .5) === canonicalNumber(b.ambientExposure ?? .5)
    && JSON.stringify(a.lights.map(canonicalPhotoLight)) === JSON.stringify(b.lights.map(canonicalPhotoLight))
    && placementFingerprint(a.templatePlacements)===placementFingerprint(b.templatePlacements)
    && a.sourcePresetRevisionId===b.sourcePresetRevisionId;
}
/** Always drain the native capture first, even when React has not received its final gesture event. */
export async function resolveCapturedPhotoRevision<Snapshot>({savedRevisionId, capture, readSavedLighting, commit, forceCommit = false}: {
  savedRevisionId: string | null;
  capture(): Promise<{snapshot: Snapshot; lighting: PhotoLightingState}>;
  readSavedLighting(revisionId: string): Promise<PhotoLightingState>;
  commit(snapshot: Snapshot): Promise<string>;
  forceCommit?: boolean;
}): Promise<{revisionId: string; snapshot: Snapshot; created: boolean}> {
  const captured = await capture();
  if (savedRevisionId && !forceCommit && samePhotoLighting(captured.lighting, await readSavedLighting(savedRevisionId))) {
    return {revisionId: savedRevisionId, snapshot: captured.snapshot, created: false};
  }
  const revisionId = await commit(captured.snapshot);
  return {revisionId, snapshot: captured.snapshot, created: true};
}
