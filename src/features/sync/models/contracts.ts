export interface SyncOperationDTO {
  opId: string;
  workspaceId: string;
  projectId: string;
  targetRevisionId?: string;
  baseRemoteVersion?: string;
  dependsOnAssetIds: readonly string[];
  kind: 'upsert' | 'delete';
  supersededByOpId?:string;
  state: 'pending' | 'syncing' | 'synced' | 'conflict' | 'failed';
}
export interface SyncConflictDTO { opId: string; projectId: string; localRevisionId?: string; remoteVersion: string }
export interface SyncResultDTO { acknowledgedOpIds: readonly string[]; conflicts: readonly SyncConflictDTO[] }
/** Only cloud projects enqueue; Project mutations and queue changes share a transaction. */
export interface SyncQueueRepository {
  listPending(workspaceId: string): Promise<readonly SyncOperationDTO[]>;
  acknowledge(opId: string, remoteVersion: string): Promise<void>;
  markConflict(opId: string, conflict: SyncConflictDTO): Promise<void>;
  markFailed(opId: string, message: string): Promise<void>;
}
/** Upload dependencies first, submit idempotently by opId, preserve local history on conflict. */
export interface SyncService {
  synchronize(workspaceId: string): Promise<SyncResultDTO>;
  resolve(conflict: SyncConflictDTO, resolution: 'local' | 'remote'): Promise<SyncResultDTO>;
}
