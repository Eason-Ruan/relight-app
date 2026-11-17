import type { TemplatePlacement } from '../../../core/models/cylinderTemplate';
import type { BusinessId, PageDTO, UTCDateTime } from '../../../core/models/common';
import type { LightingSnapshotDTO, LightSnapshotDTO } from '../../../core/models/lighting';
import type { AssetDTO } from '../../assets/models/contracts';
export type ProjectId = BusinessId;
export interface ProjectDTO {
  projectId: ProjectId;
  workspaceId: BusinessId;
  name: string;
  headRevisionId?: BusinessId;
  sourceAssetId?: BusinessId;
  createdAt: UTCDateTime;
  updatedAt: UTCDateTime;
  syncMode: 'localOnly' | 'cloud';
}
export interface ProjectSummaryDTO extends ProjectDTO { thumbnailAssetId?: BusinessId }
export interface LightingRevisionDTO {
  revisionId: BusinessId;
  projectId: ProjectId;
  parentRevisionId?: BusinessId;
  sourcePresetRevisionId?: BusinessId;
  mapId?: BusinessId;
  schemaVersion: number;
  createdAt: UTCDateTime;
  ambientExposure?: number;
  templatePlacements?: readonly TemplatePlacement[];
  lights: readonly LightSnapshotDTO[];
}
export interface ARMapDTO {
  mapId: BusinessId; projectId: ProjectId; worldMapAssetId: BusinessId;
  mapPreviewAssetId?: BusinessId; format: string; createdAt: UTCDateTime;
}
export interface CreateProjectDTO {
  workspaceId: BusinessId; name: string; sourceAsset?: AssetDTO; syncMode: ProjectDTO['syncMode'];
}
/** Read-only plan. The ViewModel/native owner applies it and captures actual results. */
export interface RestorePlanDTO {
  projectId: ProjectId;
  sourceRevisionId: BusinessId;
  expectedHead: BusinessId | null;
  snapshot: LightingSnapshotDTO;
  requiresRelocalization: boolean;
  map?: ARMapDTO;
}
/** Workspace-bound provider; ID-only methods also check ownership. */
export interface ProjectRepository {
  /** updatedAt DESC, projectId DESC. Opaque cursor; default 20, max 100. */
  list(workspaceId: BusinessId, cursor?: string, pageSize?: number): Promise<{ projects: readonly ProjectSummaryDTO[]; nextCursor?: string }>;
  create(input: CreateProjectDTO): Promise<ProjectDTO>;
  get(projectId: ProjectId): Promise<ProjectDTO>;
  /** createdAt DESC, revisionId DESC. */
  listRevisions(projectId: ProjectId, cursor?: string, pageSize?: number): Promise<PageDTO<LightingRevisionDTO>>;
  getRevision(revisionId: BusinessId): Promise<LightingRevisionDTO>;
  prepareRestore(projectId: ProjectId, revisionId: BusinessId): Promise<RestorePlanDTO>;
  /** Prepared immutable metadata; native files must already be available. */
  registerMap(map: ARMapDTO): Promise<ARMapDTO>;
  getMap(mapId: BusinessId): Promise<ARMapDTO>;
  updateMetadata(projectId: ProjectId, patch: { name?: string; syncMode?: ProjectDTO['syncMode'] }): Promise<ProjectDTO>;
  /** 停止云同步：通知云端删除副本，项目保留在本机并转为 localOnly。 */
  detachFromCloud(projectId: ProjectId): Promise<ProjectDTO>;
  /** Atomic head comparison/revision/head/optional outbox. Rejects with BusinessError. */
  commitRevision(projectId: ProjectId, expectedHead: BusinessId | null, snapshot: LightingSnapshotDTO, sourcePresetRevisionId?: BusinessId): Promise<BusinessId>;
  /** Logical delete; cloud tombstone/outbox survives until acknowledgement. */
  remove(projectId: ProjectId): Promise<void>;
  /** Initial current value or null (async for SQLite), then latest committed changes; idempotent unsubscribe. */
  observe(projectId: ProjectId, listener: (project: ProjectDTO | null) => void): () => void;
}
