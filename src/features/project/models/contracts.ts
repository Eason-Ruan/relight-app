export type ProjectId = string;
export interface ProjectSummaryDTO {
  id: ProjectId;
  title: string;
  mode: 'ar' | 'image';
  updatedAt: string;
  thumbnailAssetId?: string;
  syncRevision: string;
}
export interface LightDocumentDTO {
  lightId: string;
  space: 'arWorld' | 'imageUV';
  pose: { positionM: { x: number; y: number; z: number }; orientationQuat: readonly [number, number, number, number] };
  colorMode: 'rgb' | 'temperature';
  colorInputRGB?: readonly [number, number, number];
  colorTemperatureK?: number;
  colorTransformVersion: string;
  intensityScale: number;
}
export interface ProjectDocumentDTO extends ProjectSummaryDTO {
  schemaVersion: 1;
  lights: readonly LightDocumentDTO[];
  sourceAssetId?: string;
  mapAssetRefs?: { worldMapAssetId: string; mapPreviewAssetId?: string };
}
export interface ProjectRepository {
  list(cursor?: string): Promise<{ projects: readonly ProjectSummaryDTO[]; nextCursor?: string }>;
  get(id: ProjectId): Promise<ProjectDocumentDTO>;
  save(document: ProjectDocumentDTO, expectedRevision: string): Promise<ProjectDocumentDTO>;
  remove(id: ProjectId, expectedRevision: string): Promise<void>;
}
