import type { ProjectSummaryDTO } from '../../models/project/contracts';
import { ObservableViewModel } from '../../shared/ObservableViewModel';

export interface ProjectListSnapshot {
  status: 'unconnected' | 'loading' | 'ready' | 'error';
  projects: readonly ProjectSummaryDTO[] | null;
  message: string;
}
/** Display shell. No repository is registered and no product mutations are exposed. */
export class ProjectListViewModel extends ObservableViewModel<ProjectListSnapshot> {
  constructor() { super({ status: 'unconnected', projects: null, message: '项目资料库尚未接入。当前可使用本机 AR 补光演示。' }); }
}
