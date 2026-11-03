export interface SyncCursorDTO { revision: string; lastSyncedAt?: string }
export interface SyncConflictDTO { projectId: string; localRevision: string; remoteRevision: string }
export interface SyncResultDTO { cursor: SyncCursorDTO; changedProjectIds: readonly string[]; conflicts: readonly SyncConflictDTO[] }
export interface SyncService {
  synchronize(cursor?: SyncCursorDTO): Promise<SyncResultDTO>;
  resolve(conflict: SyncConflictDTO, resolution: 'local' | 'remote'): Promise<SyncResultDTO>;
}
