import type { ProjectRepository } from '../features/project/models/contracts';
import type { PresetRepository } from '../features/preset/models/contracts';
import type { AuthService } from '../features/auth/models/contracts';
import type { CommunityRepository } from '../features/community/models/contracts';
import type { TranslationService } from '../features/translation/models/contracts';
import type { AssetRepository } from '../features/assets/models/contracts';
import type { SyncService } from '../features/sync/models/contracts';

/** Application services are contracts only until genuine providers are integrated. */
export interface BusinessDependencies {
  projects: ProjectRepository;
  presets: PresetRepository;
  auth: AuthService;
  community: CommunityRepository;
  translation: TranslationService;
  assets: AssetRepository;
  sync: SyncService;
}
