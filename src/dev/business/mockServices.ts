/**
 * DEVELOPMENT EXAMPLE ONLY. One workspace, memory-only, no files/native/cloud/SQLite.
 * Do not register this provider in App.tsx. Restarting this factory loses all records.
 */
import type { BusinessDependencies } from '../../core/BusinessDependencies';
import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE, type PageDTO } from '../../core/models/common';
import { BusinessError } from '../../core/models/errors';
import type { LightingSnapshotDTO } from '../../core/models/lighting';
import { requireInput, validateAsset, validateId, validateLightingSnapshot, validateMap,
  validateName, validatePreparedAsset, validatePresetRevision, validateSceneReference,
  validateUTC, validateWorkspace } from '../../core/models/validation';
import type { PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { PresetDTO, PresetRevisionDTO } from '../../features/preset/models/contracts';
import type { ARMapDTO, LightingRevisionDTO, ProjectDTO } from '../../features/project/models/contracts';
import type { LightTranslationService } from '../../features/translation/models/contracts';
import type { WorkspaceDTO } from '../../features/workspace/models/contracts';

function copy<T>(value: T): T { return JSON.parse(JSON.stringify(value)) as T; }
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const record = value as Record<string, unknown>;
    return '{' + Object.keys(record).filter(k => record[k] !== undefined).sort()
      .map(k => JSON.stringify(k) + ':' + canonical(record[k])).join(',') + '}';
  }
  return JSON.stringify(value) ?? 'null';
}
function unavailable(operation: string): never {
  throw new BusinessError('NOT_IMPLEMENTED', 'Not implemented by the memory-only example.', { operation });
}
type Key = readonly [string, string];
function compare(a: Key, b: Key): number { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0; }
function page<T>(input: T[], scope: string, key: (row: T) => Key, cursor?: string, size = DEFAULT_PAGE_SIZE): PageDTO<T> {
  requireInput(Number.isInteger(size) && size >= 1 && size <= MAX_PAGE_SIZE, 'pageSize');
  let after: Key | undefined;
  if (cursor !== undefined) {
    let decoded: { v?: unknown; scope?: unknown; after?: unknown };
    try { decoded = JSON.parse(decodeURIComponent(cursor)) as typeof decoded; }
    catch { throw new BusinessError('INVALID_INPUT', 'Invalid cursor.'); }
    requireInput(decoded !== null && decoded.v === 1 && decoded.scope === scope &&
      Array.isArray(decoded.after) && decoded.after.length === 2, 'cursor');
    validateUTC(decoded.after[0]); validateId(decoded.after[1]);
    after = [decoded.after[0], decoded.after[1]];
  }
  const rows = input.sort((a, b) => -compare(key(a), key(b))).filter(row => !after || compare(key(row), after) < 0);
  const selected = rows.slice(0, size);
  return { items: copy(selected), ...(rows.length > size ? {
    nextCursor: encodeURIComponent(JSON.stringify({ v: 1, scope, after: key(selected[selected.length - 1]) })),
  } : {}) };
}
/** No spatial math. Only the explicitly missing-reference branch is simulated. */
export const missingReferenceTranslationStub: LightTranslationService = {
  resolve(_template, context) {
    if (context.reference === null) return { status: 'missingReference', missing: ['subject', 'scale'] };
    return unavailable('translation.resolve');
  },
  extract(_snapshot, reference) {
    if (reference === null) return { status: 'missingReference', missing: ['subject', 'scale'] };
    return unavailable('translation.extract');
  },
  translateColor() { return unavailable('translation.translateColor'); },
};
export interface MockBusinessOptions {
  workspace: WorkspaceDTO;
  now?: () => string;
  /** Inject the algorithm owner's implementation to exercise positive extraction separately. */
  translation?: LightTranslationService;
}
export type MockBusinessServices = Pick<BusinessDependencies, 'workspaces' | 'projects' | 'presets' | 'assets' | 'lightTranslation'> & {
  readonly scope: 'mock-memory-only';
};
export function createMockBusinessServices(options: MockBusinessOptions): MockBusinessServices {
  validateWorkspace(options.workspace);
  const workspace = copy(options.workspace);
  const records = new Map<string, ProjectDTO>();
  const deleted = new Set<string>();
  const revisions = new Map<string, LightingRevisionDTO>();
  const maps = new Map<string, ARMapDTO>();
  const assets = new Map<string, PreparedAssetDTO>();
  const presets = new Map<string, PresetDTO>();
  const presetRevisions = new Map<string, PresetRevisionDTO>();
  const removedPresetRoots = new Map<string,PresetDTO>();
  const listeners = new Map<string, Set<(value: ProjectDTO | null) => void>>();
  const translation = options.translation ?? missingReferenceTranslationStub;
  let sequence = 0;
  const id = (kind: string) => 'mock-' + kind + '-' + String(++sequence).padStart(6, '0');
  function now(): string { const value = options.now?.() ?? new Date().toISOString(); validateUTC(value); return value; }
  function scope(workspaceId: string): void {
    validateId(workspaceId, 'workspaceId');
    if (workspaceId !== workspace.workspaceId) throw new BusinessError('WORKSPACE_MISMATCH', 'Workspace does not match this service instance.');
  }
  function project(projectId: string): ProjectDTO {
    validateId(projectId, 'projectId');
    const found = records.get(projectId);
    if (!found || deleted.has(projectId)) throw new BusinessError('NOT_FOUND', 'Project not found.');
    scope(found.workspaceId); return found;
  }
  function revision(revisionId: string): LightingRevisionDTO {
    validateId(revisionId, 'revisionId');
    const found = revisions.get(revisionId);
    if (!found) throw new BusinessError('NOT_FOUND', 'Revision not found.');
    project(found.projectId); return found;
  }
  function asset(assetId: string): PreparedAssetDTO {
    validateId(assetId, 'assetId');
    const found = assets.get(assetId);
    if (!found) throw new BusinessError('ASSET_UNAVAILABLE', 'Prepared asset is not registered.', { assetId });
    scope(found.metadata.workspaceId); return found;
  }
  function presetRevision(revisionId: string): PresetRevisionDTO {
    validateId(revisionId, 'presetRevisionId');
    const found = presetRevisions.get(revisionId);
    if (!found) throw new BusinessError('NOT_FOUND', 'Personal preset revision not found.');
    const root=presets.get(found.presetId)??removedPresetRoots.get(found.presetId);
    if(!root)throw new BusinessError('NOT_FOUND','Personal preset revision not found.');
    scope(root.workspaceId); return found;
  }
  function notify(projectId: string): void {
    for (const listener of [...(listeners.get(projectId) ?? [])]) {
      // Observer exceptions must never turn an already committed operation into a failed save.
      try { listener(deleted.has(projectId) ? null : copy(records.get(projectId) ?? null)); } catch { /* Example observer is isolated. */ }
    }
  }
  function snapshotFor(row: LightingRevisionDTO): LightingSnapshotDTO {
    const map = row.mapId ? maps.get(row.mapId) : undefined;
    return { schemaVersion: row.schemaVersion, lights: copy(row.lights), ambientExposure:row.ambientExposure ?? 0.5,templatePlacements:row.templatePlacements, ...(map ? {
      mapId: map.mapId, mapAssetRefs: { worldMapAssetId: map.worldMapAssetId,
        ...(map.mapPreviewAssetId ? { mapPreviewAssetId: map.mapPreviewAssetId } : {}) },
    } : {}) };
  }
  function importPreset(template: PresetRevisionDTO, name: string): PresetRevisionDTO {
    validatePresetRevision(template); validateName(name);
    const timestamp = now(), presetId = id('preset'), presetRevisionId = id('preset-revision');
    const saved: PresetRevisionDTO = { ...copy(template), presetId, presetRevisionId, createdAt: timestamp };
    presetRevisions.set(presetRevisionId, saved);
    presets.set(presetId, { presetId, workspaceId: workspace.workspaceId, name, headPresetRevisionId: presetRevisionId });
    return copy(saved);
  }
  const services: MockBusinessServices = {
    scope: 'mock-memory-only',
    workspaces: { async getCurrent() { return copy(workspace); } },
    lightTranslation: translation,
    assets: {
      async registerPrepared(input) {
        validatePreparedAsset(input); scope(input.metadata.workspaceId);
        const existing = assets.get(input.metadata.assetId);
        requireInput(!existing || canonical(existing) === canonical(input), 'assetId.immutable');
        assets.set(input.metadata.assetId, copy(input)); return copy(input.metadata);
      },
      async getMetadata(assetId) { return copy(asset(assetId).metadata); },
      async importToPersistentStorage() { return unavailable('assets.importToPersistentStorage'); },
      async resolveLocalUri() { return unavailable('assets.resolveLocalUri'); },
      async upload() { return unavailable('assets.upload'); },
      async remove(assetId) {
        asset(assetId);
        requireInput(![...records.values()].some(p => p.sourceAssetId === assetId) &&
          ![...maps.values()].some(m => m.worldMapAssetId === assetId || m.mapPreviewAssetId === assetId), 'assetId.inUse');
        assets.delete(assetId);
      },
    },
    projects: {
      async list(workspaceId, cursor, size) {
        scope(workspaceId);
        const result = page([...records.values()].filter(p => !deleted.has(p.projectId)), 'projects:' + workspaceId,
          p => [new Date(p.updatedAt).toISOString(), p.projectId], cursor, size);
        return { projects: result.items, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
      },
      async create(input) {
        scope(input.workspaceId); validateName(input.name);
        requireInput(input.syncMode === 'localOnly' || input.syncMode === 'cloud', 'syncMode');
        if (input.syncMode === 'cloud') return unavailable('cloud project/outbox');
        if (input.sourceAsset) {
          validateAsset(input.sourceAsset); scope(input.sourceAsset.workspaceId);
          requireInput(['image', 'video'].includes(input.sourceAsset.kind), 'sourceAsset.kind');
          requireInput(canonical(asset(input.sourceAsset.assetId).metadata) === canonical(input.sourceAsset), 'sourceAsset');
        }
        const timestamp = now(), projectId = id('project');
        const value: ProjectDTO = { projectId, workspaceId: input.workspaceId, name: input.name,
          syncMode: input.syncMode, createdAt: timestamp, updatedAt: timestamp,
          ...(input.sourceAsset ? { sourceAssetId: input.sourceAsset.assetId } : {}) };
        records.set(projectId, value); notify(projectId); return copy(value);
      },
      async get(projectId) { return copy(project(projectId)); },
      async getRevision(revisionId) { return copy(revision(revisionId)); },
      async listRevisions(projectId, cursor, size) {
        project(projectId);
        return page([...revisions.values()].filter(r => r.projectId === projectId), 'revisions:' + projectId,
          r => [new Date(r.createdAt).toISOString(), r.revisionId], cursor, size);
      },
      async prepareRestore(projectId, revisionId) {
        const p = project(projectId), r = revision(revisionId);
        requireInput(r.projectId === projectId, 'revision.projectId');
        const map = r.mapId ? maps.get(r.mapId) : undefined;
        if (r.mapId && !map) throw new BusinessError('MAP_NOT_READY', 'Historical map metadata is unavailable.');
        return { projectId, sourceRevisionId: revisionId, expectedHead: p.headRevisionId ?? null,
          snapshot: copy(snapshotFor(r)), requiresRelocalization: !!map, ...(map ? { map: copy(map) } : {}) };
      },
      async registerMap(input) {
        validateMap(input); project(input.projectId);
        const world = asset(input.worldMapAssetId);
        requireInput(world.metadata.kind === 'worldMap', 'worldMapAssetId.kind');
        for (const assetId of [input.worldMapAssetId, input.mapPreviewAssetId].filter((v): v is string => v !== undefined)) {
          const item = asset(assetId);
          if (item.locator.kind === 'nativeArchive') requireInput(item.locator.mapId === input.mapId, 'map.assetLocator');
        }
        if (input.mapPreviewAssetId) requireInput(asset(input.mapPreviewAssetId).metadata.kind === 'mapPreview', 'mapPreviewAssetId.kind');
        const previous = maps.get(input.mapId);
        requireInput(!previous || canonical(previous) === canonical(input), 'mapId.immutable');
        maps.set(input.mapId, copy(input)); return copy(input);
      },
      async getMap(mapId) {
        validateId(mapId, 'mapId'); const map = maps.get(mapId);
        if (!map) throw new BusinessError('NOT_FOUND', 'Map not found.');
        project(map.projectId); return copy(map);
      },
      async detachFromCloud(projectId) {
        const p = project(projectId);
        if (p.syncMode === 'localOnly') return copy(p);
        return unavailable('cloud project/outbox');
      },
      async updateMetadata(projectId, patch) {
        const p = project(projectId);
        requireInput(Object.keys(patch).every(k => k === 'name' || k === 'syncMode'), 'patch');
        if (patch.name !== undefined) validateName(patch.name);
        if (patch.syncMode !== undefined) {
          requireInput(patch.syncMode === 'localOnly' || patch.syncMode === 'cloud', 'syncMode');
          if (patch.syncMode === 'cloud') return unavailable('cloud project/outbox');
        }
        const updated = { ...p, ...(patch.name !== undefined ? { name: patch.name } : {}),
          ...(patch.syncMode !== undefined ? { syncMode: patch.syncMode } : {}), updatedAt: now() };
        records.set(projectId, updated); notify(projectId); return copy(updated);
      },
      async commitRevision(projectId, expectedHead, snapshot, sourcePresetRevisionId) {
        const p = project(projectId);
        if (expectedHead !== null) validateId(expectedHead, 'expectedHead');
        validateLightingSnapshot(snapshot);
        if ((p.headRevisionId ?? null) !== expectedHead) {
          throw new BusinessError('HEAD_CONFLICT', 'Project head changed.', { expectedHead, actualHead: p.headRevisionId ?? null });
        }
        if (sourcePresetRevisionId !== undefined) presetRevision(sourcePresetRevisionId);
        if (snapshot.lights.some(l => l.space === 'imageUV')) {
          requireInput(p.sourceAssetId !== undefined && asset(p.sourceAssetId).metadata.kind === 'image', 'sourceAsset.image');
        }
        if (snapshot.mapId) {
          const map = maps.get(snapshot.mapId);
          if (!map || map.projectId !== projectId) throw new BusinessError('MAP_NOT_READY', 'Register this project map before committing.');
          requireInput(map.worldMapAssetId === snapshot.mapAssetRefs?.worldMapAssetId &&
            map.mapPreviewAssetId === snapshot.mapAssetRefs?.mapPreviewAssetId, 'mapAssetRefs');
          asset(map.worldMapAssetId); if (map.mapPreviewAssetId) asset(map.mapPreviewAssetId);
        }
        // All validation happens before mutation, with no async gap. This is not a SQLite transaction.
        const timestamp = now(), revisionId = id('revision');
        const saved: LightingRevisionDTO = {
          revisionId, projectId, schemaVersion: snapshot.schemaVersion, lights: copy(snapshot.lights), createdAt: timestamp,
          ...(snapshot.templatePlacements?{templatePlacements:copy(snapshot.templatePlacements)}:{}),
          ...(snapshot.ambientExposure !== undefined ? {ambientExposure:snapshot.ambientExposure} : {}),
          ...(expectedHead ? { parentRevisionId: expectedHead } : {}), ...(snapshot.mapId ? { mapId: snapshot.mapId } : {}),
          ...(sourcePresetRevisionId ? { sourcePresetRevisionId } : {}),
        };
        revisions.set(revisionId, saved);
        records.set(projectId, { ...p, headRevisionId: revisionId, updatedAt: timestamp });
        notify(projectId); return revisionId;
      },
      async remove(projectId) { project(projectId); deleted.add(projectId); notify(projectId); },
      observe(projectId, listener) {
        validateId(projectId, 'projectId');
        const set = listeners.get(projectId) ?? new Set<(value: ProjectDTO | null) => void>();
        listeners.set(projectId, set); set.add(listener);
        try { listener(deleted.has(projectId) ? null : copy(records.get(projectId) ?? null)); } catch { /* Isolated observer. */ }
        return () => { set.delete(listener); if (set.size === 0) listeners.delete(projectId); };
      },
    },
    presets: {
      async listMine(workspaceId, cursor, size) {
        scope(workspaceId);
        const result = page([...presets.values()], 'presets:' + workspaceId,
          p => [new Date(presetRevision(p.headPresetRevisionId).createdAt).toISOString(), p.presetId], cursor, size);
        return { presets: result.items, ...(result.nextCursor ? { nextCursor: result.nextCursor } : {}) };
      },
      async get(presetId) {
        validateId(presetId, 'presetId'); const p = presets.get(presetId);
        if (!p) throw new BusinessError('NOT_FOUND', 'Preset not found.'); scope(p.workspaceId); return copy(p);
      },
      async listRevisions(presetId, cursor, size) {
        await services.presets.get(presetId);
        return page([...presetRevisions.values()].filter(r => r.presetId === presetId), 'preset-revisions:' + presetId,
          r => [new Date(r.createdAt).toISOString(), r.presetRevisionId], cursor, size);
      },
      async getRevision(revisionId) { return copy(presetRevision(revisionId)); },
      async importRevision(template, settings) { return importPreset(template, settings?.name ?? 'Imported example preset'); },
      async commitRevision(presetId,expectedHead,input){
        const p=await services.presets.get(presetId);
        if(p.headPresetRevisionId!==expectedHead)throw new BusinessError('HEAD_CONFLICT','Template head changed.');
        const version:PresetRevisionDTO={presetId,presetRevisionId:id('preset-revision'),createdAt:now(),...copy(input)};
        validatePresetRevision(version);presetRevisions.set(version.presetRevisionId,version);
        presets.set(presetId,{...p,headPresetRevisionId:version.presetRevisionId});return copy(version);
      },
      async rename(presetId,name){validateName(name);const p=await services.presets.get(presetId);const updated={...p,name};presets.set(presetId,updated);return copy(updated);},
      async remove(presetId){const root=await services.presets.get(presetId);removedPresetRoots.set(presetId,root);presets.delete(presetId);},
      async saveFromCylinderTemplate(payload,options={}){
        const input={schemaVersion:3,lightIntents:[],cylinderTemplate:copy(payload)};
        const candidate:PresetRevisionDTO={presetId:'temporary',presetRevisionId:'temporary-revision',createdAt:now(),...input};
        validatePresetRevision(candidate);
        requireInput((options.presetId===undefined)===(options.expectedHead===undefined),'preset.options');
        if(options.presetId){
          const revision=await services.presets.commitRevision(options.presetId,options.expectedHead!,input);
          if(options.name!==undefined)await services.presets.rename(options.presetId,options.name);
          return revision;
        }
        return importPreset(candidate,options.name??'布光模板');
      },
      async saveFromLightingRevision(revisionId, reference) {
        const r = revision(revisionId);
        if (reference !== null) {
          validateSceneReference(reference);
          const ar = !!r.mapId;
          requireInput(ar ? reference.space === 'arWorld' && reference.mapId === r.mapId : reference.space === 'imageUV', 'reference.space');
        }
        const result = translation.extract(copy(snapshotFor(r)), reference);
        if (result.status !== 'resolved') return copy(result);
        const candidate: PresetRevisionDTO = { presetId: 'temporary', presetRevisionId: 'temporary-revision',
          schemaVersion: 1, lightIntents: copy(result.value), createdAt: now() };
        return { status: 'resolved', value: importPreset(candidate, 'From ' + project(r.projectId).name) };
      },
    },
  };
  return services;
}
