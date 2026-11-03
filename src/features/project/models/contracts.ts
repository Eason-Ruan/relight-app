import type { LightingSnapshotDTO, LightSnapshotDTO } from '../../../core/models/lighting';
import type { AssetDTO } from '../../assets/models/contracts';
export type ProjectId = string;
export interface ProjectDTO {
  projectId: ProjectId;
  workspaceId: string;
  name: string;
  headRevisionId?: string;
  sourceAssetId?: string;
  createdAt: string;
  updatedAt: string;
  syncMode: 'localOnly' | 'cloud';
}
export interface ProjectSummaryDTO extends ProjectDTO { thumbnailAssetId?: string }
export interface LightingRevisionDTO {
  revisionId: string;
  projectId: ProjectId;
  parentRevisionId?: string;
  sourcePresetRevisionId?: string;
  mapId?: string;
  schemaVersion: number;
  createdAt: string;
  lights: readonly LightSnapshotDTO[];
}
export interface ARMapDTO { mapId: string; projectId: ProjectId; worldMapAssetId: string; mapPreviewAssetId?: string; format: string; createdAt: string }
export interface CreateProjectDTO { workspaceId: string; name: string; sourceAsset?: AssetDTO; syncMode: ProjectDTO['syncMode'] }
/** Sole project writer: revisions are immutable; files/references and sync queue commit together. */
export interface ProjectRepository {
  list(workspaceId: string, cursor?: string): Promise<{ projects: readonly ProjectSummaryDTO[]; nextCursor?: string }>;
  create(input: CreateProjectDTO): Promise<ProjectDTO>;
  get(projectId: ProjectId): Promise<ProjectDTO>;
  getRevision(revisionId: string): Promise<LightingRevisionDTO>;
  updateMetadata(projectId: ProjectId, patch: { name?: string; syncMode?: ProjectDTO['syncMode'] }): Promise<ProjectDTO>;
  commitRevision(projectId: ProjectId, expectedHead: string | null, snapshot: LightingSnapshotDTO, sourcePresetRevisionId?: string): Promise<string>;
  remove(projectId: ProjectId): Promise<void>;
  observe(projectId: ProjectId, listener: (project: ProjectDTO | null) => void): () => void;
}
