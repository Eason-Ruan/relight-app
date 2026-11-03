import type { LightIntentDTO, SceneReferenceDTO, TranslationResultDTO } from '../../../core/models/lighting';
export interface PresetDTO { presetId: string; workspaceId: string; name: string; headPresetRevisionId: string }
export interface PresetRevisionDTO { presetRevisionId: string; presetId: string; schemaVersion: number; lightIntents: readonly LightIntentDTO[]; createdAt: string }
export interface PresetRepository {
  listMine(workspaceId: string, cursor?: string): Promise<{ presets: readonly PresetDTO[]; nextCursor?: string }>;
  getRevision(presetRevisionId: string): Promise<PresetRevisionDTO>;
  saveFromLightingRevision(revisionId: string, reference: SceneReferenceDTO | null): Promise<TranslationResultDTO<PresetRevisionDTO>>;
  importRevision(template: PresetRevisionDTO): Promise<PresetRevisionDTO>;
}
