import {afterEach, describe, expect, it} from 'vitest';
import {mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, unlinkSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {CloudService, digest} from './CloudService';
import {acquireDataDirectory, INCOMPLETE_FILE, LOCK_FILE} from './DataDirectoryLock';
import {backupCloudData, checkCloudData, restoreCloudBackup, runMaintenance, verifyCloudBackup} from './maintenance';
import {imageSnapshotFixture, presetFixture} from '../src/dev/business/fixtures';

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, {recursive: true, force: true}); });
async function fixture() {
  const root = mkdtempSync(join(process.env.TEMP ?? tmpdir(), 'relight-maintenance-')); roots.push(root);
  const data = join(root, 'data'), snapshot = join(root, 'backup'), restored = join(root, 'restored');
  const service = new CloudService({databasePath: join(data, 'cloud.sqlite'), objectsPath: join(data, 'objects'),
    verifyApple: async () => ({sub: 'synthetic-maintenance-user'})});
  try {
    const challenge = service.challenge(), credential = await service.signIn({challengeId: challenge.challengeId, identityToken: 'TEST-ONLY'});
    const identity = service.authenticate('Bearer ' + credential.token), bytes = Buffer.from('synthetic-backup-image');
    const asset = {assetId: 'asset-backup', workspaceId: identity.workspaceId, kind: 'image' as const,
      contentType: 'image/jpeg', byteSize: bytes.length, sha256: digest(bytes)};
    const registered = service.registerAsset(identity, asset);
    writeFileSync(join(data, 'objects', registered.objectKey), bytes);
    service.db.raw.prepare('UPDATE assets SET ready=1').run();
    const time = '2026-11-05T12:00:00.000Z';
    const revision = {revisionId: 'revision-backup', projectId: 'project-backup', createdAt: time, ...imageSnapshotFixture()};
    const request = {opId: 'op-backup', projectId: 'project-backup', targetRevisionId: revision.revisionId,
      baseRemoteVersion: null, kind: 'upsert' as const,
      document: {project: {projectId: 'project-backup', workspaceId: identity.workspaceId, name: 'Backup fixture',
        sourceAssetId: asset.assetId, headRevisionId: revision.revisionId, syncMode: 'cloud' as const, createdAt: time, updatedAt: time},
      revisions: [revision], maps: [], presets: [], assets: [asset]}};
    const receipt = service.mutate(identity, request);
    service.publish(identity, {name: 'Backup preset', revision: presetFixture()});
    return {root, data, snapshot, restored, identity, request, receipt, objectKey: registered.objectKey, bytes};
  } finally { service.db.close(); }
}

describe('offline maintenance with real SQLite and object files', () => {
  it('backs up and restores projects, immutable history, operation receipts, files and public presets', async () => {
    const f = await fixture();
    const report = await backupCloudData(f.data, f.snapshot, true);
    expect(report).toEqual({databaseSchemaVersion: 7, readyAssets: 1, objectFiles: 1});
    expect(verifyCloudBackup(f.snapshot)).toEqual(report);
    expect(restoreCloudBackup(f.snapshot, f.restored, true)).toEqual(report);
    const restored = new CloudService({databasePath: join(f.restored, 'cloud.sqlite'), objectsPath: join(f.restored, 'objects'),
      verifyApple: async () => { throw new Error('Not used'); }});
    try {
      expect(restored.getProject(f.identity, 'project-backup').document.revisions).toHaveLength(1);
      expect(restored.mutate(f.identity, f.request)).toEqual(f.receipt);
      expect(restored.inspectAsset(f.identity, 'asset-backup').metadata.sha256).toBe(digest(f.bytes));
      expect(restored.browse('Backup').presets).toHaveLength(1);
    } finally { restored.db.close(); }
    expect(checkCloudData(f.restored, true).readyAssets).toBe(1);
    expect(readdirSync(f.data)).not.toContain(LOCK_FILE);
  });

  it('uses a SQLite snapshot that includes committed rows still in WAL', async () => {
    const f = await fixture();
    // A read handle prevents the usual final-connection close checkpoint; no writer is active.
    const {DatabaseSync} = await import('node:sqlite');
    const reader = new DatabaseSync(join(f.data, 'cloud.sqlite'), {readOnly: true});
    reader.prepare('SELECT COUNT(*) FROM projects').get();
    const writer = new DatabaseSync(join(f.data, 'cloud.sqlite'));
    writer.prepare('INSERT INTO users VALUES(?,?,?)').run('wal-user', 'wal-subject', '2026-11-05T12:00:00.000Z');
    writer.close();
    try {
      await backupCloudData(f.data, f.snapshot, true);
      const snapshot = new DatabaseSync(join(f.snapshot, 'cloud.sqlite'), {readOnly: true});
      try { expect(snapshot.prepare('SELECT user_id FROM users WHERE user_id=?').get('wal-user')).toBeDefined(); }
      finally { snapshot.close(); }
    } finally { reader.close(); }
  });

  it('requires explicit offline acknowledgement and refuses an active data lock', async () => {
    const f = await fixture();
    await expect(backupCloudData(f.data, f.snapshot)).rejects.toThrow('--offline');
    expect(() => checkCloudData(f.data)).toThrow('--offline');
    const release = acquireDataDirectory(f.data);
    try {
      expect(() => acquireDataDirectory(f.data)).toThrow('locked');
      await expect(backupCloudData(f.data, f.snapshot, true)).rejects.toThrow('locked');
      expect(() => checkCloudData(f.data, true)).toThrow('locked');
    } finally { release(); }
    release(); // same owner release is idempotent
  });

  it('refuses existing or nested targets without changing their content', async () => {
    const f = await fixture(); mkdirSync(f.snapshot); writeFileSync(join(f.snapshot, 'keep.txt'), 'keep');
    await expect(backupCloudData(f.data, f.snapshot, true)).rejects.toThrow();
    expect(readFileSync(join(f.snapshot, 'keep.txt'), 'utf8')).toBe('keep');
    await expect(backupCloudData(f.data, join(f.data, 'backup'), true)).rejects.toThrow('non-nested');
    await expect(backupCloudData(f.data, f.data, true)).rejects.toThrow('non-nested');
  });

  it('rejects corrupt or missing ready files before publishing any backup', async () => {
    const f = await fixture();
    writeFileSync(join(f.data, 'objects', f.objectKey), 'corrupt');
    await expect(backupCloudData(f.data, f.snapshot, true)).rejects.toThrow('corrupt');
    unlinkSync(join(f.data, 'objects', f.objectKey));
    expect(() => checkCloudData(f.data, true)).toThrow('Missing');
    expect(readdirSync(f.root)).not.toContain('backup');
  });

  it('detects tampered snapshots and never overwrites a restore target', async () => {
    const f = await fixture(); await backupCloudData(f.data, f.snapshot, true);
    mkdirSync(f.restored); writeFileSync(join(f.restored, 'keep.txt'), 'keep');
    expect(() => restoreCloudBackup(f.snapshot, f.restored, true)).toThrow();
    expect(readFileSync(join(f.restored, 'keep.txt'), 'utf8')).toBe('keep');
    writeFileSync(join(f.snapshot, 'objects', f.objectKey), 'tampered');
    expect(() => verifyCloudBackup(f.snapshot)).toThrow('checksum');
    expect(() => restoreCloudBackup(f.snapshot, join(f.root, 'unsafe'), true)).toThrow('checksum');
    expect(readdirSync(f.root)).not.toContain('unsafe');
  });

  it('refuses traversal, duplicates and missing inventory entries in a manifest', async () => {
    const f = await fixture(); await backupCloudData(f.data, f.snapshot, true);
    const path = join(f.snapshot, 'manifest.json'), original = readFileSync(path, 'utf8');
    const manifest = JSON.parse(original);
    manifest.files[0].path = '../outside'; writeFileSync(path, JSON.stringify(manifest));
    expect(() => verifyCloudBackup(f.snapshot)).toThrow('Unsafe manifest');
    const duplicate = JSON.parse(original); duplicate.files.push(duplicate.files[0]); writeFileSync(path, JSON.stringify(duplicate));
    expect(() => verifyCloudBackup(f.snapshot)).toThrow('Duplicate');
    const missing = JSON.parse(original); missing.files.pop(); writeFileSync(path, JSON.stringify(missing));
    expect(() => verifyCloudBackup(f.snapshot)).toThrow('inventory');
  });

  it('blocks incomplete data roots and does not delete another owner lock', async () => {
    const f = await fixture();
    writeFileSync(join(f.data, INCOMPLETE_FILE), 'interrupted');
    expect(() => acquireDataDirectory(f.data)).toThrow('incomplete');
    unlinkSync(join(f.data, INCOMPLETE_FILE));
    const release = acquireDataDirectory(f.data);
    writeFileSync(join(f.data, LOCK_FILE), 'changed-owner');
    expect(release).toThrow('ownership');
    expect(readFileSync(join(f.data, LOCK_FILE), 'utf8')).toBe('changed-owner');
  });

  it('ignores unfinished upload files but includes completed object inventory', async () => {
    const f = await fixture(); writeFileSync(join(f.data, 'objects', 'upload.pending'), 'unfinished');
    await backupCloudData(f.data, f.snapshot, true);
    expect(readdirSync(join(f.snapshot, 'objects'))).toEqual([f.objectKey]);
    expect(verifyCloudBackup(f.snapshot).objectFiles).toBe(1);
  });

  it('rejects unsupported schemas and leaves them unchanged', async () => {
    const f = await fixture(), {DatabaseSync} = await import('node:sqlite');
    const db = new DatabaseSync(join(f.data, 'cloud.sqlite')); db.exec('PRAGMA user_version=99'); db.close();
    await expect(backupCloudData(f.data, f.snapshot, true)).rejects.toThrow('Unsupported cloud schema');
    const check = new DatabaseSync(join(f.data, 'cloud.sqlite'), {readOnly: true});
    try { expect(check.prepare('PRAGMA user_version').get()!.user_version).toBe(99); } finally { check.close(); }
  });

  it('validates CLI flags and runs check/backup/verify/restore using the same public commands', async () => {
    const f = await fixture();
    await expect(runMaintenance(['backup', '--data', f.data, '--offline', '--offline'])).rejects.toThrow('duplicate');
    await expect(runMaintenance(['restore', '--snapshot'])).rejects.toThrow('Missing');
    await expect(runMaintenance(['erase', '--data', f.data])).rejects.toThrow('Unknown');
    expect((await runMaintenance(['check-data', '--data', f.data, '--offline']))!.readyAssets).toBe(1);
    await runMaintenance(['backup', '--data', f.data, '--destination', f.snapshot, '--offline']);
    expect((await runMaintenance(['verify', '--snapshot', f.snapshot]))!.readyAssets).toBe(1);
    expect((await runMaintenance(['restore', '--snapshot', f.snapshot, '--destination', f.restored, '--offline']))!.readyAssets).toBe(1);
  });
});
