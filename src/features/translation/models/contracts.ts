import type { ColorInputDTO, LightDraftDTO, LightIntentDTO, LightingSnapshotDTO, RGB, SceneReferenceDTO, TranslationResultDTO } from '../../../core/models/lighting';
import type { PresetRevisionDTO } from '../../preset/models/contracts';

export type NativeLightDraftDTO = LightDraftDTO;
export interface LightCapabilitiesDTO {
  maxLights: number;
  supportedSpaces: readonly LightDraftDTO['space'][];
  supportedColorModes: readonly ColorInputDTO['colorMode'][];
  orientationSupported: boolean;
  temperatureRangeK?: readonly [number, number];
}
export interface LightSceneContextDTO {
  projectId: string;
  space: LightDraftDTO['space'];
  mapId?: string;
  reference: SceneReferenceDTO | null;
  capabilities: LightCapabilitiesDTO;
}
export type UIColourInputDTO =
  | { encoding: 'srgb' | 'linearSrgb'; rgb: RGB }
  | { encoding: 'temperature'; kelvin: number };
/** Pure light/preset coordinate and parameter translation; no network, storage or UI. */
export interface LightTranslationService {
  resolve(template: PresetRevisionDTO, sceneContext: LightSceneContextDTO): TranslationResultDTO<readonly NativeLightDraftDTO[]>;
  extract(snapshot: LightingSnapshotDTO, reference: SceneReferenceDTO | null): TranslationResultDTO<readonly LightIntentDTO[]>;
  translateColor(input: UIColourInputDTO, capabilities: LightCapabilitiesDTO): TranslationResultDTO<{ input: ColorInputDTO; inputTransformVersion: string }>;
}
