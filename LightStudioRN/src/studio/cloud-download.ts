import type { LocalStore } from '@relight/mobile';
import type { accountCloudServices } from '@relight/cloud';

type CloudServices = ReturnType<typeof accountCloudServices>;

const errorCode = (error: unknown) =>
  error && typeof error === 'object' && 'code' in error ? String(error.code) : null;

/** Pull remote changes without replacing a project that has unuploaded local work. */
export async function pullCloudProjects(
  scope: LocalStore,
  services: CloudServices,
  assertCurrent: () => void,
): Promise<number> {
  const pending = new Set((await scope.syncQueue.listPending(scope.workspace.workspaceId)).map((operation) => operation.projectId));
  let cursor: string | undefined;
  let downloaded = 0;
  let firstError: unknown;
  do {
    assertCurrent();
    const page = await services.client.listProjects(cursor);
    const assetBytes = (record: (typeof page.projects)[number]) =>
      record.document.assets.reduce((total, asset) => total + asset.byteSize, 0);
    const ordered = [...page.projects].sort((a, b) => assetBytes(a) - assetBytes(b));
    for (const record of ordered) {
      assertCurrent();
      const id = record.document.project.projectId;
      if (pending.has(id)) continue;
      try {
        const status = await scope.syncQueue.status(id);
        if (status.state === 'localOnly' || status.remoteVersion === record.remoteVersion) continue;
      } catch (error) {
        if (errorCode(error) !== 'NOT_FOUND') throw error;
      }
      try {
        await services.sync.pull(id);
        downloaded++;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'HEAD_CONFLICT') continue;
        if (code === 'UNAUTHENTICATED' || code === 'SESSION_CHANGED' || code === 'NETWORK_FAILURE') throw error;
        firstError ??= error;
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  if (firstError !== undefined) throw firstError;
  return downloaded;
}
