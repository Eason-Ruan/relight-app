import type { WorkspaceRepository } from '../features/workspace/models/contracts';
import type { ProjectRepository } from '../features/project/models/contracts';
import type { PresetRepository } from '../features/preset/models/contracts';
import type { AuthService } from '../features/auth/models/contracts';
import type { CommunityRepository } from '../features/community/models/contracts';
import type { LightTranslationService } from '../features/translation/models/contracts';
import type { AssetRepository } from '../features/assets/models/contracts';
import type { SyncService } from '../features/sync/models/contracts';

/** Full service contract. LocalStore wires workspace/project/assets/presets and a validated translation boundary; AccountService and accountCloudServices compose auth/community/sync for signed-in workspaces. */
export interface BusinessDependencies {
  workspaces: WorkspaceRepository;
  projects: ProjectRepository;
  presets: PresetRepository;
  auth: AuthService;
  community: CommunityRepository;
  lightTranslation: LightTranslationService;
  assets: AssetRepository;
  sync: SyncService;
}
