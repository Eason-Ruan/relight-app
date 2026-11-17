import type { CylinderTemplatePayload } from '../../../core/models/cylinderTemplate';
import type { BusinessId, PageDTO, UTCDateTime } from '../../../core/models/common';
import type { LightIntentDTO, SceneReferenceDTO, TranslationResultDTO } from '../../../core/models/lighting';
export interface PresetDTO { presetId: BusinessId; workspaceId: BusinessId; name: string; headPresetRevisionId: BusinessId }
export interface PresetRevisionDTO {
  presetRevisionId: BusinessId; presetId: BusinessId; schemaVersion: number;
  cylinderTemplate?: CylinderTemplatePayload;
  lightIntents: readonly LightIntentDTO[]; createdAt: UTCDateTime;
}
export type PresetRevisionInputDTO = Pick<PresetRevisionDTO,'schemaVersion'|'lightIntents'|'cylinderTemplate'>;
export function isLiveCameraPlan(revision: PresetRevisionInputDTO): boolean {
  return revision.schemaVersion===2 && revision.cylinderTemplate===undefined && revision.lightIntents.length>0;
}
export type SavePresetOptionsDTO =
  | {name?:string;presetId?:never;expectedHead?:never}
  | {name?:string;presetId:BusinessId;expectedHead:BusinessId};
/** Workspace-bound. Import, apply and capture/commit are distinct actions. */
export interface PresetRepository {
  listMine(workspaceId: BusinessId, cursor?: string, pageSize?: number): Promise<{ presets: readonly PresetDTO[]; nextCursor?: string }>;
  get(presetId: BusinessId): Promise<PresetDTO>;
  listRevisions(presetId: BusinessId, cursor?: string, pageSize?: number): Promise<PageDTO<PresetRevisionDTO>>;
  /** Immutable history remains readable after the personal library entry is soft deleted. */
  getRevision(presetRevisionId: BusinessId): Promise<PresetRevisionDTO>;
  /** No mutation on missingReference; successful extraction creates an immutable version. */
  saveFromLightingRevision(revisionId: BusinessId, reference: SceneReferenceDTO | null, options?: SavePresetOptionsDTO): Promise<TranslationResultDTO<PresetRevisionDTO>>;
  /** Save a captured portable cylinder directly, independent of projects and world maps. */
  saveFromCylinderTemplate(payload:CylinderTemplatePayload,options?:SavePresetOptionsDTO):Promise<PresetRevisionDTO>;
  /** Append a full immutable template version, with optimistic head comparison. */
  commitRevision(presetId:BusinessId,expectedHead:BusinessId,input:PresetRevisionInputDTO):Promise<PresetRevisionDTO>;
  rename(presetId:BusinessId,name:string):Promise<PresetDTO>;
  /** Soft delete: existing project history still retains its original template version ID. */
  remove(presetId:BusinessId):Promise<void>;
  /** Allocate personal IDs; never overwrite the incoming version or apply to a project. */
  importRevision(template: PresetRevisionDTO, options?: { name?: string }): Promise<PresetRevisionDTO>;
}
