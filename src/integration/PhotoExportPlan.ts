import type {ProjectRepository,LightingRevisionDTO} from '../features/project/models/contracts';
import type {AssetRepository} from '../features/assets/models/contracts';
import {photoLightsFromSnapshot} from './PhotoLighting';
import {photoNativeDrafts} from '../features/photo/photoNativeDrafts';
import type {PhotoExportRequest} from '../../modules/spatial-relight/src/types';

export interface SavedExportPlan {
  projectId: string;
  projectName: string;
  revision: LightingRevisionDTO;
  source?: {assetId: string; uri: string};
}
/** Resolve once. A later head change cannot change an open export or its retry. */
export async function loadSavedExportPlan(
  repositories: {projects: Pick<ProjectRepository,'get'|'getRevision'>; assets: Pick<AssetRepository,'resolveLocalUri'|'getMetadata'>},
  projectId: string,
  requestedRevisionId?: string,
  resolveSource = true,
): Promise<SavedExportPlan> {
  const project = await repositories.projects.get(projectId);
  const revisionId = requestedRevisionId || project.headRevisionId;
  if (!revisionId) throw new Error('请先保存灯光方案再导出');
  const revision = await repositories.projects.getRevision(revisionId);
  if (revision.projectId !== project.projectId) throw new Error('所选方案不属于当前项目');
  let source: SavedExportPlan['source'];
  if (resolveSource && project.sourceAssetId) {
    const metadata = await repositories.assets.getMetadata(project.sourceAssetId);
    if (metadata.workspaceId !== project.workspaceId) throw new Error('素材不属于当前工作空间');
    if (metadata.kind === 'image') source = {assetId: metadata.assetId, uri: await repositories.assets.resolveLocalUri(metadata.assetId)};
  }
  return {projectId: project.projectId, projectName: project.name || '布光项目',
    revision: JSON.parse(JSON.stringify(revision)) as LightingRevisionDTO, ...(source ? {source} : {})};
}
export function photoExportRequest(plan: SavedExportPlan, format: PhotoExportRequest['format'], quality: PhotoExportRequest['quality']): PhotoExportRequest {
  if (!plan.source) throw new Error('当前项目没有可导出的图片原素材');
  if (plan.revision.lights.some(light => light.space !== 'imageUV')) throw new Error('图片成片仅支持图片灯光方案');
  return {sourceAssetId: plan.source.assetId, sourceUri: plan.source.uri, revisionId: plan.revision.revisionId,
    snapshot: {lights: photoNativeDrafts(photoLightsFromSnapshot(plan.revision.lights)), ambientExposure: plan.revision.ambientExposure ?? 0.5}, format, quality};
}
export function lightingExportJSON(plan: SavedExportPlan, exportedAt = new Date().toISOString()): string {
  return JSON.stringify({format: 'LightStudio lighting information', version: 2,
    project: {id: plan.projectId, name: plan.projectName}, revisionId: plan.revision.revisionId,
    exportedAt, ambientExposure: plan.revision.ambientExposure ?? 0.5,
    lights: plan.revision.lights}, null, 2);
}
