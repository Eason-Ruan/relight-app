import type {TemplatePlacement} from '../../core/models/cylinderTemplate';
import type {SceneReferenceDTO,TranslationResultDTO} from '../../core/models/lighting';
import type {PresetRevisionDTO,SavePresetOptionsDTO} from '../preset/models/contracts';
import type {LightCapabilitiesDTO} from '../translation/models/contracts';
import type { CapturedSnapshot, LightDraft } from '../../../modules/spatial-relight/src/types';
export interface ProjectEditorOpenResult {
  projectId: string; projectName?: string; headRevisionId?: string; revisionId?: string; mapId?: string; sourcePresetRevisionId?:string;
  lights?: LightDraft[]; ambientExposure?: number; referenceImageUri?: string; templatePlacements?: readonly TemplatePlacement[];
}
/** ViewModel captures authoritative native state; this port commits business data afterward. */
export interface ProjectEditorPort {
  open(revisionId?: string): Promise<ProjectEditorOpenResult>;
  readonly conversionAvailable?:boolean;
  preparePreset?(revisionId:string,reference:SceneReferenceDTO|null,capabilities:LightCapabilitiesDTO):Promise<TranslationResultDTO<readonly LightDraft[]>>;
  saveAsPreset?(reference:SceneReferenceDTO|null,options?:SavePresetOptionsDTO):Promise<TranslationResultDTO<PresetRevisionDTO>>;
  save(capture: CapturedSnapshot, expectedDraftSeq: number, expectedStateRevision: number, sourcePresetRevisionId?:string, templatePlacements?:readonly TemplatePlacement[]): Promise<string>;
}
