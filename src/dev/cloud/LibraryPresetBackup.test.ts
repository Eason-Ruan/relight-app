import {afterEach, describe, expect, it} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LocalStore} from '../../infrastructure/storage/LocalStore';
import {nodeDatabase, NodeFiles, nodeId} from '../../infrastructure/storage/testing';
import {livePlanIntents} from '../../integration/LivePlanService';
import {validateLibrarySnapshot} from '../../features/cloud/library';

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function device() {
  const root = mkdtempSync(join(tmpdir(), 'relight-preset-backup-'));
  const connection = nodeDatabase(join(root, 'db.sqlite'));
  const store = await LocalStore.open({db: connection.db, files: new NodeFiles(join(root, 'files')), id: nodeId});
  cleanups.push(async () => {
    connection.db.close();
    rmSync(root, {recursive: true, force: true});
  });
  return store;
}

const identity = [0, 0, 0, 1] as const;
const pose = {positionM: {x: 0, y: 0, z: 0}, orientationQuat: identity};
const light = {
  lightId: 'light-1',
  space: 'arWorld' as const,
  pose: {positionM: {x: 0.3, y: 0.1, z: -1.2}, orientationQuat: identity},
  colorMode: 'rgb' as const,
  colorInputRGB: [1, 0.9, 0.8] as [number, number, number],
  intensityScale: 1.4,
  enabled: true,
  kind: 'area' as const,
  areaWidth: 0.6,
  areaHeight: 0.4,
  softness: 0.5,
};

describe('live plan (schema v2) survives the cloud library backup', () => {
  it('validates, restores on another device and keeps the spatial light data', async () => {
    const first = await device();
    const workspaceId = first.workspace.workspaceId;
    const intents = livePlanIntents([light], pose, 0.5);
    const revision = await first.presets.importRevision(
      {presetId: 'plan-1', presetRevisionId: 'plan-1-rev-1', schemaVersion: 2, lightIntents: intents, createdAt: '2026-11-18T01:00:00.000Z'},
      {name: '实时方案'},
    );
    expect(revision.schemaVersion).toBe(2);

    const snapshot = await first.library.snapshot();
    expect(snapshot.presets).toHaveLength(1);
    // 服务端与客户端共用同一个校验器：v2 方案必须能通过，否则整个资料库备份会被拒。
    expect(() => validateLibrarySnapshot(snapshot)).not.toThrow();
    expect(snapshot.presets[0].revisions[0].schemaVersion).toBe(2);

    const second = await device();
    // second 的 workspace 不同，恢复时按备份内容导入为新的个人方案。
    const restored = await second.library.mergeCloudBackup('backup-1', {...snapshot, workspaceId: second.workspace.workspaceId}, true);
    expect(restored).toEqual({imported: 1, alreadyImported: false});

    const after = await second.library.snapshot();
    expect(after.presets).toHaveLength(1);
    expect(after.presets[0].name).toBe('实时方案');
    const saved = after.presets[0].revisions[0];
    expect(saved.schemaVersion).toBe(2);
    expect(saved.lightIntents[0].cameraPositionM).toMatchObject({z: -1.2});
    expect(saved.lightIntents[0].kind).toBe('area');
  });
});
