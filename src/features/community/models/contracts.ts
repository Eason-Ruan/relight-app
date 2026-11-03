export interface CommunityPostDTO { id: string; authorId: string; title: string; previewAssetId: string; presetId?: string; publishedAt: string }
export interface CommunityRepository {
  list(cursor?: string): Promise<{ posts: readonly CommunityPostDTO[]; nextCursor?: string }>;
  get(id: string): Promise<CommunityPostDTO>;
}
