import type { PresetRevisionDTO } from '../../preset/models/contracts';
export interface CommunityPresetDTO { publicationId: string; presetRevisionId: string; presetId: string; authorId: string; name: string; previewAssetId?: string; publishedAt: string }
/** Browse/fetch, import into personal presets and apply are distinct actions. */
export interface CommunityRepository {
  browse(query: string, cursor?: string): Promise<{ presets: readonly CommunityPresetDTO[]; nextCursor?: string }>;
  fetchRevision(presetRevisionId: string): Promise<PresetRevisionDTO>;
  publish(presetRevisionId: string): Promise<string>;
}
