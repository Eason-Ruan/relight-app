import type { AssetDTO, PreparedAssetDTO } from '../../features/assets/models/contracts';
import type { ProjectDTO, LightingRevisionDTO, ARMapDTO } from '../../features/project/models/contracts';
export interface AssetRow {
  asset_id: string; workspace_id: string; kind: AssetDTO['kind']; content_type: string;
  byte_size: number; sha256: string; width_px: number | null; height_px: number | null; duration_ms: number | null;
  locator_kind: 'relativePath' | 'nativeArchive' | null; local_relative_path: string | null;
  native_map_id: string | null; native_part: 'worldMap' | 'reference' | null;
}
export function assetDTO(r: AssetRow): AssetDTO {
  return { assetId: r.asset_id, workspaceId: r.workspace_id, kind: r.kind, contentType: r.content_type,
    byteSize: r.byte_size, sha256: r.sha256,
    ...(r.width_px !== null ? { widthPx: r.width_px } : {}),
    ...(r.height_px !== null ? { heightPx: r.height_px } : {}),
    ...(r.duration_ms !== null ? { durationMs: r.duration_ms } : {}) };
}
export function preparedDTO(r: AssetRow): PreparedAssetDTO | null {
  if (r.locator_kind === 'relativePath' && r.local_relative_path) return { metadata: assetDTO(r),
    locator: { kind: 'relativePath', relativePath: r.local_relative_path } };
  if (r.locator_kind === 'nativeArchive' && r.native_map_id && r.native_part) return { metadata: assetDTO(r),
    locator: { kind: 'nativeArchive', mapId: r.native_map_id, part: r.native_part } };
  return null;
}
export interface ProjectRow {
  project_id: string; workspace_id: string; name: string; source_asset_id: string | null;
  head_revision_id: string | null; sync_mode: ProjectDTO['syncMode']; created_at: string; updated_at: string; deleted_at: string | null;
}
export function projectDTO(r: ProjectRow): ProjectDTO {
  return { projectId: r.project_id, workspaceId: r.workspace_id, name: r.name, syncMode: r.sync_mode,
    createdAt: r.created_at, updatedAt: r.updated_at,
    ...(r.source_asset_id ? { sourceAssetId: r.source_asset_id } : {}),
    ...(r.head_revision_id ? { headRevisionId: r.head_revision_id } : {}) };
}
export interface RevisionRow {
  revision_id: string; project_id: string; parent_revision_id: string | null; source_preset_revision_id: string | null;
  map_id: string | null; schema_version: number; created_at: string; lights_json: string; ambient_exposure: number | null; template_placements_json: string | null;
}
export function revisionDTO(r: RevisionRow): LightingRevisionDTO {
  const placements = JSON.parse(r.template_placements_json ?? '[]') as NonNullable<LightingRevisionDTO['templatePlacements']>;
  return { revisionId: r.revision_id, projectId: r.project_id, schemaVersion: r.schema_version, createdAt: r.created_at,
    ...(r.ambient_exposure != null ? {ambientExposure:r.ambient_exposure} : {}),
    ...(placements.length ? {templatePlacements:placements} : {}),
    lights: JSON.parse(r.lights_json) as LightingRevisionDTO['lights'],
    ...(r.parent_revision_id ? { parentRevisionId: r.parent_revision_id } : {}),
    ...(r.source_preset_revision_id ? { sourcePresetRevisionId: r.source_preset_revision_id } : {}),
    ...(r.map_id ? { mapId: r.map_id } : {}) };
}
export interface MapRow { map_id: string; project_id: string; world_map_asset_id: string; map_preview_asset_id: string | null; format: string; created_at: string }
export function mapDTO(r: MapRow): ARMapDTO {
  return { mapId: r.map_id, projectId: r.project_id, worldMapAssetId: r.world_map_asset_id,
    format: r.format, createdAt: r.created_at, ...(r.map_preview_asset_id ? { mapPreviewAssetId: r.map_preview_asset_id } : {}) };
}
