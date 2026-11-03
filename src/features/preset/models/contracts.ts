import type { LightDocumentDTO } from '../../project/models/contracts';
export interface PresetDTO { id: string; title: string; schemaVersion: 1; lights: readonly LightDocumentDTO[]; previewAssetId?: string }
export interface PresetRepository {
  list(cursor?: string): Promise<{ presets: readonly PresetDTO[]; nextCursor?: string }>;
  get(id: string): Promise<PresetDTO>;
}
