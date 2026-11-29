import type { CylinderTemplatePayload } from './cylinderTemplate';
import { LIGHTING_SCHEMA_VERSION } from './common';
import { BusinessError } from './errors';
import { isPhotoDepth } from './photoDepth';
import type { LightingSnapshotDTO, LightDraftDTO, SceneReferenceDTO } from './lighting';
import type { AssetDTO, PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { PresetRevisionDTO } from '../../features/preset/models/contracts';
import type { ARMapDTO } from '../../features/project/models/contracts';
import type { WorkspaceDTO } from '../../features/workspace/models/contracts';

export function requireInput(condition: unknown, field: string): asserts condition {
  if (!condition) throw new BusinessError('INVALID_INPUT', 'Invalid business input.', { field });
}
function record(value: unknown, field: string): Record<string, unknown> {
  requireInput(value !== null && typeof value === 'object' && !Array.isArray(value), field);
  return value as Record<string, unknown>;
}
function keys(value: Record<string, unknown>, allowed: string[], field: string): void {
  requireInput(Object.keys(value).every(key => allowed.includes(key)), field);
}
export function validateId(value: unknown, field = 'id'): asserts value is string {
  requireInput(typeof value === 'string' && value.length > 0 && value.length <= 256 &&
    value.trim() === value && !/[\\/?#:\s\x00-\x1f\x7f]/.test(value), field);
}
export function validateName(value: unknown): asserts value is string {
  requireInput(typeof value === 'string' && value.trim().length > 0 && value.length <= 120, 'name');
}
export function validateUTC(value: unknown): asserts value is string {
  requireInput(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value), 'createdAt');
  const time = Date.parse(value);
  requireInput(Number.isFinite(time) &&
    new Date(time).toISOString() === (value.includes('.') ? value : value.replace('Z', '.000Z')), 'createdAt');
}
function finite(value: unknown, field: string): asserts value is number {
  requireInput(typeof value === 'number' && Number.isFinite(value), field);
}
function positive(value: unknown, field: string): void { finite(value, field); requireInput(value > 0, field); }
function nonnegative(value: unknown, field: string): void { finite(value, field); requireInput(value >= 0, field); }
function vector(value: unknown, field: string): void {
  const v = record(value, field); keys(v, ['x', 'y', 'z'], field);
  for (const axis of ['x', 'y', 'z']) finite(v[axis], field + '.' + axis);
}
function tuple(value: unknown, size: number, field: string): asserts value is number[] {
  requireInput(Array.isArray(value) && value.length === size, field);
  for (const channel of value) finite(channel, field);
}
function quaternion(value: unknown): void {
  tuple(value, 4, 'orientationQuat');
  requireInput(Math.abs(Math.hypot(...value) - 1) < 0.0001, 'orientationQuat');
}
function rgb(value: unknown, field: string): void {
  tuple(value, 3, field);
  requireInput(value.every(channel => channel >= 0 && channel <= 1), field);
}
function color(value: Record<string, unknown>): void {
  if (value.colorMode === 'rgb') {
    rgb(value.colorInputRGB, 'colorInputRGB');
    requireInput(value.colorTemperatureK === undefined, 'colorTemperatureK');
  } else {
    requireInput(value.colorMode === 'temperature' && value.colorInputRGB === undefined, 'colorMode');
    positive(value.colorTemperatureK, 'colorTemperatureK');
  }
}
export function validateSchemaVersion(value: unknown): void {
  requireInput(Number.isSafeInteger(value) && Number(value) > 0, 'schemaVersion');
  if (value !== 1 && value !== LIGHTING_SCHEMA_VERSION) throw new BusinessError('UNSUPPORTED_SCHEMA_VERSION', 'Unsupported payload schema.', { schemaVersion: value });
}
export function validateLightingSnapshot(input: unknown): asserts input is LightingSnapshotDTO {
  const value = record(input, 'snapshot');
  keys(value, ['schemaVersion', 'lights', 'mapId', 'mapAssetRefs', 'ambientExposure', 'templatePlacements'], 'snapshot');
  if (value.ambientExposure !== undefined) {
    finite(value.ambientExposure, 'ambientExposure');
    requireInput(value.ambientExposure >= 0 && value.ambientExposure <= 1.2, 'ambientExposure');
  }
  validateSchemaVersion(value.schemaVersion);
  requireInput(Array.isArray(value.lights), 'lights');
  const ids = new Set<string>();
  const spaces = new Set<string>();
  for (const item of value.lights) {
    const light = record(item, 'light');
    keys(light, ['lightId', 'space', 'pose', 'colorMode', 'colorInputRGB', 'colorTemperatureK',
      'intensityScale', 'colorLinearRGB', 'colorTransformVersion', 'photoAppearance',
      'kind', 'enabled', 'areaWidth', 'areaHeight', 'softness', 'coneAngleDeg', 'aimTarget'], 'light');
    validateId(light.lightId, 'lightId');
    requireInput(!ids.has(light.lightId), 'lightId'); ids.add(light.lightId);
    requireInput(light.space === 'imageUV' || light.space === 'arWorld', 'space');
    spaces.add(light.space);
    const pose = record(light.pose, 'pose');
    quaternion(pose.orientationQuat);
    if (light.space === 'arWorld') {
      keys(pose, ['positionM', 'orientationQuat'], 'pose'); vector(pose.positionM, 'positionM');
    } else {
      keys(pose, ['u', 'v', 'zPreview', 'orientationQuat'], 'pose');
      for (const axis of ['u', 'v']) finite(pose[axis], axis);
      requireInput(isPhotoDepth(pose.zPreview), 'zPreview');
    }
    if (light.photoAppearance !== undefined) {
      requireInput(light.space === 'imageUV', 'photoAppearance.space');
      const a=record(light.photoAppearance,'photoAppearance'); keys(a,['kind','areaSize','softness'],'photoAppearance');
      requireInput(['area','point','spot'].includes(String(a.kind)),'photoAppearance.kind');
      for(const field of ['areaSize','softness']) if(a[field]!==undefined){finite(a[field],field);requireInput(Number(a[field])>=0&&Number(a[field])<=1,field);}
    }
    color(light); rgb(light.colorLinearRGB, 'colorLinearRGB');
    requireInput(typeof light.colorTransformVersion === 'string' && light.colorTransformVersion.length > 0, 'colorTransformVersion');
    if(light.aimTarget!==undefined)vector(light.aimTarget,'aimTarget');
    nonnegative(light.intensityScale, 'intensityScale');
    if (value.schemaVersion === 1) requireInput(['kind','enabled','areaWidth','areaHeight','softness','coneAngleDeg'].every(field=>light[field]===undefined),'light.v1');
    if (value.schemaVersion === 2) {
      validateLightParameters(light, light.space as string);
      requireInput(Number(light.intensityScale) <= 4, 'intensityScale');
      if (light.colorMode === 'temperature') range(light.colorTemperatureK, 2700, 8000, 'colorTemperatureK');
    }
  }
  if (value.schemaVersion === 2) requireInput(value.lights.filter(l => (l as Record<string, unknown>).enabled === true).length <= 8, 'lights.enabled');
  requireInput(spaces.size <= 1, 'lights.space');
  if(value.templatePlacements!==undefined){
    requireInput(Array.isArray(value.templatePlacements),'templatePlacements');
    for(const entry of value.templatePlacements){
      const placement=record(entry,'templatePlacement');keys(placement,['presetRevisionId','cylinder','lightIds','sourceLightIds'],'templatePlacement');validateId(placement.presetRevisionId,'presetRevisionId');
      const cylinder=record(placement.cylinder,'cylinder');keys(cylinder,['space','center','diameter','height','yaw'],'cylinder');
      requireInput(cylinder.space==='arWorld'||cylinder.space==='imageUV','cylinder.space');
      requireInput(spaces.size===0||spaces.has(cylinder.space),'cylinder.space');vector(cylinder.center,'cylinder.center');positive(cylinder.diameter,'cylinder.diameter');positive(cylinder.height,'cylinder.height');finite(cylinder.yaw,'cylinder.yaw');
      requireInput(Array.isArray(placement.lightIds),'templatePlacement.lightIds');
      if(placement.sourceLightIds!==undefined){requireInput(Array.isArray(placement.sourceLightIds)&&placement.sourceLightIds.length===placement.lightIds.length,'templatePlacement.sourceLightIds');const sourceIds=new Set<string>();for(const id of placement.sourceLightIds){validateId(id,'templatePlacement.sourceLightId');requireInput(!sourceIds.has(id),'templatePlacement.sourceLightId');sourceIds.add(id);}}
      const members=new Set<string>();for(const id of placement.lightIds){validateId(id,'templatePlacement.lightId');requireInput(ids.has(id)&&!members.has(id),'templatePlacement.lightId');members.add(id);}
    }
  }
  const ar = spaces.has('arWorld') || value.mapId !== undefined;
  if (ar) {
    requireInput(!spaces.has('imageUV'), 'mapId');
    validateId(value.mapId, 'mapId');
    const refs = record(value.mapAssetRefs, 'mapAssetRefs');
    keys(refs, ['worldMapAssetId', 'mapPreviewAssetId'], 'mapAssetRefs');
    validateId(refs.worldMapAssetId, 'worldMapAssetId');
    if (refs.mapPreviewAssetId !== undefined) validateId(refs.mapPreviewAssetId, 'mapPreviewAssetId');
  } else requireInput(value.mapAssetRefs === undefined, 'mapAssetRefs');
}
export function validateAsset(input: unknown): asserts input is AssetDTO {
  const a = record(input, 'asset');
  keys(a, ['assetId', 'workspaceId', 'kind', 'contentType', 'byteSize', 'sha256', 'widthPx', 'heightPx', 'durationMs'], 'asset');
  validateId(a.assetId, 'assetId'); validateId(a.workspaceId, 'workspaceId');
  requireInput(['image', 'video', 'worldMap', 'mapPreview', 'modelWeights'].includes(String(a.kind)), 'kind');
  requireInput(typeof a.contentType === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(a.contentType), 'contentType');
  requireInput(Number.isSafeInteger(a.byteSize) && Number(a.byteSize) >= 0, 'byteSize');
  requireInput(typeof a.sha256 === 'string' && /^[a-f0-9]{64}$/.test(a.sha256), 'sha256');
  for (const field of ['widthPx', 'heightPx']) if (a[field] !== undefined) requireInput(Number.isSafeInteger(a[field]) && Number(a[field]) > 0, field);
  if (a.durationMs !== undefined) requireInput(Number.isSafeInteger(a.durationMs) && Number(a.durationMs) >= 0, 'durationMs');
}
export function validatePreparedAsset(input: unknown): asserts input is PreparedAssetDTO {
  const prepared = record(input, 'preparedAsset'); keys(prepared, ['metadata', 'locator'], 'preparedAsset');
  validateAsset(prepared.metadata);
  const locator = record(prepared.locator, 'locator');
  if (locator.kind === 'relativePath') {
    keys(locator, ['kind', 'relativePath'], 'locator');
    requireInput(typeof locator.relativePath === 'string' && locator.relativePath.length > 0 &&
      !/[\\:\0]/.test(locator.relativePath) && !locator.relativePath.startsWith('/') &&
      locator.relativePath.split('/').every(part => part.length > 0 && part !== '.' && part !== '..'), 'relativePath');
  } else {
    keys(locator, ['kind', 'mapId', 'part'], 'locator');
    requireInput(locator.kind === 'nativeArchive', 'locator.kind'); validateId(locator.mapId, 'mapId');
    requireInput(locator.part === 'worldMap' || locator.part === 'reference', 'locator.part');
    requireInput(prepared.metadata.kind === (locator.part === 'worldMap' ? 'worldMap' : 'mapPreview'), 'locator.part');
  }
}
export function validateMap(input: unknown): asserts input is ARMapDTO {
  const map = record(input, 'map');
  keys(map, ['mapId', 'projectId', 'worldMapAssetId', 'mapPreviewAssetId', 'format', 'createdAt'], 'map');
  for (const field of ['mapId', 'projectId', 'worldMapAssetId']) validateId(map[field], field);
  if (map.mapPreviewAssetId !== undefined) validateId(map.mapPreviewAssetId, 'mapPreviewAssetId');
  requireInput(typeof map.format === 'string' && map.format.length > 0, 'format'); validateUTC(map.createdAt);
}
export function validateWorkspace(input: unknown): asserts input is WorkspaceDTO {
  const workspace = record(input, 'workspace');
  keys(workspace, ['workspaceId', 'label', 'accountUserId', 'createdAt'], 'workspace');
  validateId(workspace.workspaceId, 'workspaceId'); validateName(workspace.label); validateUTC(workspace.createdAt);
  if (workspace.accountUserId !== undefined) validateId(workspace.accountUserId, 'accountUserId');
}
export function validateSceneReference(input: unknown): asserts input is SceneReferenceDTO {
  const ref = record(input, 'reference'); quaternion(ref.orientationQuat);
  if (ref.space === 'arWorld') {
    keys(ref, ['space', 'mapId', 'originM', 'orientationQuat', 'metersPerUnit'], 'reference');
    validateId(ref.mapId, 'mapId'); vector(ref.originM, 'originM'); positive(ref.metersPerUnit, 'metersPerUnit');
  } else {
    requireInput(ref.space === 'imageUV', 'reference.space');
    keys(ref, ['space', 'originUV', 'orientationQuat', 'uvPerUnit', 'zPreviewPerUnit'], 'reference');
    const uv = record(ref.originUV, 'originUV'); keys(uv, ['u', 'v'], 'originUV');
    for (const axis of ['u', 'v']) { finite(uv[axis], axis); requireInput(Number(uv[axis]) >= 0 && Number(uv[axis]) <= 1, axis); }
    positive(ref.uvPerUnit, 'uvPerUnit'); positive(ref.zPreviewPerUnit, 'zPreviewPerUnit');
  }
}
export function validatePresetRevision(input: unknown): asserts input is PresetRevisionDTO {
  const p = record(input, 'presetRevision');
  keys(p, ['presetRevisionId', 'presetId', 'schemaVersion', 'lightIntents', 'cylinderTemplate', 'createdAt'], 'presetRevision');
  validateId(p.presetId, 'presetId'); validateId(p.presetRevisionId, 'presetRevisionId');
  validateUTC(p.createdAt);
  requireInput(Number.isSafeInteger(p.schemaVersion) && Number(p.schemaVersion)>0,'schemaVersion');
  if(p.schemaVersion!==1&&p.schemaVersion!==2&&p.schemaVersion!==3)throw new BusinessError('UNSUPPORTED_SCHEMA_VERSION','Unsupported preset schema.',{schemaVersion:p.schemaVersion});
  requireInput(Array.isArray(p.lightIntents), 'lightIntents');
  if(p.schemaVersion===3||(p.schemaVersion===2&&p.cylinderTemplate!==undefined)){
    requireInput(p.lightIntents.length===0,'lightIntents.cylinder');
    validateCylinderTemplate(p.cylinderTemplate);
    return;
  }
  requireInput(p.cylinderTemplate===undefined,'cylinderTemplate.v1');
  const ids = new Set<string>();
  for (const item of p.lightIntents) {
    const intent = record(item, 'lightIntent');
    keys(intent, p.schemaVersion===2 ? ['lightId','role','directionRelative','distanceScale','orientationQuat','color','intensityScale','cameraPositionM','cameraOrientationQuat','kind','enabled','areaWidth','areaHeight','softness','coneAngleDeg','ambientExposure'] : ['lightId', 'role', 'directionRelative', 'distanceScale', 'orientationQuat', 'color', 'intensityScale'], 'lightIntent');
    validateId(intent.lightId, 'lightId'); requireInput(!ids.has(intent.lightId), 'lightId'); ids.add(intent.lightId);
    if (intent.role !== undefined) requireInput(typeof intent.role === 'string', 'role');
    vector(intent.directionRelative, 'directionRelative');
    const direction = intent.directionRelative as { x: number; y: number; z: number };
    requireInput(Math.abs(Math.hypot(direction.x, direction.y, direction.z) - 1) < 0.0001, 'directionRelative');
    positive(intent.distanceScale, 'distanceScale'); quaternion(intent.orientationQuat);
    const c = record(intent.color, 'color'); keys(c, ['colorMode', 'colorInputRGB', 'colorTemperatureK'], 'color'); color(c);
    nonnegative(intent.intensityScale, 'intensityScale');
    if(p.schemaVersion===2){
      vector(intent.cameraPositionM,'cameraPositionM');quaternion(intent.cameraOrientationQuat);
      requireInput(typeof intent.enabled==='boolean','enabled');
      range(intent.ambientExposure,0,1.2,'ambientExposure');
      validateLightParameters(intent,'arWorld');
    }
  }
}

/** Validate portable business drafts without treating them as a captured/saved snapshot. */
export function validateLightDrafts(input:unknown):asserts input is readonly LightDraftDTO[]{
  requireInput(Array.isArray(input),'drafts');
  const lights=input.map(value=>{
    const light=record(value,'draft');
    keys(light,['lightId','space','pose','colorMode','colorInputRGB','colorTemperatureK','intensityScale','kind','enabled','areaWidth','areaHeight','softness','coneAngleDeg','aimTarget'],'draft');
    return {...light,colorLinearRGB:[0,0,0],colorTransformVersion:'draft-validation'};
  });
  const ar=lights.some(l=>'space' in l&&l.space==='arWorld');
  validateLightingSnapshot({schemaVersion:lights.some(l=>'kind' in l && l.kind!==undefined)?2:1,lights,...(ar?{mapId:'draft-validation-map',mapAssetRefs:{worldMapAssetId:'draft-validation-asset'}}:{})});
}

function range(value:unknown,min:number,max:number,field:string):void {
  finite(value,field); requireInput(value >= min && value <= max,field);
}
function validateLightParameters(light:Record<string,unknown>,space:string):void {
  requireInput(['point','area','spot'].includes(String(light.kind)),'kind');
  requireInput(typeof light.enabled === 'boolean','enabled');
  for (const field of ['areaWidth','areaHeight']) {
    if (light.kind === 'area' || light[field] !== undefined) range(light[field],space === 'arWorld' ? .05 : .02,space === 'arWorld' ? 2 : 1,field);
  }
  if (light.kind === 'point') requireInput(light.areaWidth===undefined && light.areaHeight===undefined && light.softness===undefined && light.coneAngleDeg===undefined,'point.parameters');
  if (light.kind === 'area') requireInput(light.coneAngleDeg===undefined,'area.parameters');
  if (light.kind === 'spot') requireInput(light.areaWidth===undefined && light.areaHeight===undefined,'spot.parameters');
  if (light.kind === 'area' || light.kind === 'spot') range(light.softness,0,1,'softness');
  if (light.kind === 'spot' || light.coneAngleDeg !== undefined) range(light.coneAngleDeg,5,120,'coneAngleDeg');
}

/** Portable, versioned capture; no world map, URI or absolute scene position is accepted. */
export function validateCylinderTemplate(input:unknown):asserts input is CylinderTemplatePayload {
  const p=record(input,'cylinderTemplate');keys(p,['version','compensationVersion','sourceSpace','diameter','height','ambientExposure','lights'],'cylinderTemplate');
  requireInput(p.version===2,'cylinderTemplate.version');requireInput(p.compensationVersion===1,'cylinderTemplate.compensationVersion');
  requireInput(p.sourceSpace==='arWorld'||p.sourceSpace==='imageUV','cylinderTemplate.sourceSpace');
  positive(p.diameter,'diameter');positive(p.height,'height');range(p.ambientExposure,0,1.2,'ambientExposure');
  requireInput(Array.isArray(p.lights)&&p.lights.length<=128,'cylinderTemplate.lights');
  const ids=new Set<string>();let enabled=0;
  for(const entry of p.lights){
    const light=record(entry,'cylinderTemplate.light');keys(light,['lightId','kind','enabled','color','intensityScale','offset','orientationQuat','aimOffset','areaWidth','areaHeight','softness','coneAngleDeg','sourceFalloff'],'cylinderTemplate.light');
    validateId(light.lightId,'lightId');requireInput(!ids.has(light.lightId),'lightId');ids.add(light.lightId);
    vector(light.offset,'offset');quaternion(light.orientationQuat);if(light.aimOffset!==undefined)vector(light.aimOffset,'aimOffset');
    const c=record(light.color,'color');keys(c,['colorMode','colorInputRGB','colorTemperatureK'],'color');color(c);
    if(c.colorMode==='temperature')range(c.colorTemperatureK,2700,8000,'colorTemperatureK');
    range(light.intensityScale,0,4,'intensityScale');positive(light.sourceFalloff,'sourceFalloff');
    validateLightParameters(light,p.sourceSpace as string);if(light.enabled)enabled++;
  }
  requireInput(enabled<=8,'lights.enabled');
}
