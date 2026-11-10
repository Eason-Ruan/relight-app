import type { BusinessId, UTCDateTime } from '../../../core/models/common';
/** Local creation does not require signing in. Account migration is a later contract. */
export interface WorkspaceDTO {
  workspaceId: BusinessId;
  label: string;
  accountUserId?: BusinessId;
  createdAt: UTCDateTime;
}
export interface WorkspaceRepository { getCurrent(): Promise<WorkspaceDTO> }
