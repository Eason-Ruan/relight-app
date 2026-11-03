import type { ProjectRepository } from '../models/project/contracts';
import type { PresetRepository } from '../models/preset/contracts';
import type { AuthService } from '../models/auth/contracts';
import type { CommunityRepository } from '../models/community/contracts';
import type { LightTranslationService } from '../models/translation/contracts';
import type { AssetRepository } from '../models/assets/contracts';
import type { SyncService } from '../models/sync/contracts';

/** Application services are contracts only until genuine providers are integrated. */
export interface BusinessDependencies {
  projects: ProjectRepository;
  presets: PresetRepository;
  auth: AuthService;
  community: CommunityRepository;
  lightTranslation: LightTranslationService;
  assets: AssetRepository;
  sync: SyncService;
}
