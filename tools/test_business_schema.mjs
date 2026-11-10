/** Fresh-database PROPOSAL validation only. Never opens or migrates user databases. */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

const sql = readFileSync(new URL('../docs/database/schema-v1.proposal.sql', import.meta.url), 'utf8');
const db = new DatabaseSync(':memory:');
let count = 0;
function check(name, body) { body(); count++; console.log('PASS: ' + name); }
function transaction(body) {
  db.exec('BEGIN IMMEDIATE');
  try { body(); db.exec('COMMIT'); } catch (error) { db.exec('ROLLBACK'); throw error; }
}
function asset(id, workspace, kind = 'image', extra = {}) {
  db.prepare(`INSERT INTO assets
    (asset_id, workspace_id, kind, content_type, byte_size, sha256, locator_kind, local_relative_path, native_map_id, native_part, created_at)
    VALUES (?, ?, ?, 'application/octet-stream', 1, ?, ?, ?, ?, ?, ?)`)
    .run(id, workspace, kind, 'a'.repeat(64), extra.locatorKind ?? 'relativePath', extra.path ?? 'media/example',
      extra.mapId ?? null, extra.part ?? null, '2026-11-04T12:00:00.000Z');
}
function project(id, workspace, mode = 'localOnly', source = null) {
  db.prepare(`INSERT INTO projects
    (project_id, workspace_id, name, source_asset_id, sync_mode, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, workspace, id, source, mode,
      '2026-11-04T12:00:00.000Z', '2026-11-04T12:00:00.000Z');
}
function revision(id, projectId, workspace = 'w1', space = 'imageUV', mapId = null, lights = '[]') {
  db.prepare(`INSERT INTO lighting_revisions
    (revision_id, workspace_id, project_id, map_id, space, schema_version, lights_json, created_at)
    VALUES (?, ?, ?, ?, ?, 1, ?, ?)`).run(id, workspace, projectId, mapId, space, lights, '2026-11-04T12:00:00.000Z');
}
try {
  db.exec(sql);
  check('proposal creates 8 tables and schema version 1', () => {
    assert.equal(db.prepare("SELECT count(*) n FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'").get().n, 8);
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(db.prepare('PRAGMA foreign_keys').get().foreign_keys, 1);
  });
  db.exec(`INSERT INTO workspaces VALUES ('w1', NULL, 'offline', '2026-11-04T12:00:00.000Z'),
    ('w2', NULL, 'other', '2026-11-04T12:00:00.000Z');`);
  asset('image1', 'w1'); asset('image2', 'w2');
  project('p1', 'w1', 'localOnly', 'image1'); project('p2', 'w1'); project('p3', 'w2');
  check('foreign keys reject cross-workspace source assets', () => {
    assert.throws(() => project('cross-project', 'w1', 'localOnly', 'image2'), /FOREIGN KEY/);
  });
  check('version + matching project head can commit together', () => {
    transaction(() => {
      revision('r1', 'p1');
      db.prepare("UPDATE projects SET head_revision_id='r1' WHERE project_id='p1'").run();
    });
    assert.equal(db.prepare("SELECT head_revision_id FROM projects WHERE project_id='p1'").get().head_revision_id, 'r1');
    assert.throws(() => db.exec("UPDATE lighting_revisions SET lights_json='[]' WHERE revision_id='r1'"), /IMMUTABLE_LIGHTING_REVISION/);
  });
  check('stale expectedHead rolls back inserted version', () => {
    assert.throws(() => transaction(() => {
      revision('stale-revision', 'p1');
      const updated = db.prepare("UPDATE projects SET head_revision_id='stale-revision' WHERE project_id='p1' AND head_revision_id IS NULL").run();
      if (updated.changes !== 1) throw new Error('HEAD_CONFLICT');
    }), /HEAD_CONFLICT/);
    assert.equal(db.prepare("SELECT count(*) n FROM lighting_revisions WHERE revision_id='stale-revision'").get().n, 0);
  });
  check('deferred project head rejects another project revision', () => {
    assert.throws(() => transaction(() => db.exec("UPDATE projects SET head_revision_id='r1' WHERE project_id='p2'")), /FOREIGN KEY/);
  });
  check('invalid JSON and non-array snapshots are rejected', () => {
    assert.throws(() => revision('bad-json', 'p1', 'w1', 'imageUV', null, '{'), /CHECK/);
    assert.throws(() => revision('bad-array', 'p1', 'w1', 'imageUV', null, '{}'), /CHECK/);
    assert.throws(() => revision('missing-map', 'p1', 'w1', 'arWorld'), /CHECK/);
  });
  asset('world1', 'w1', 'worldMap');
  db.exec(`INSERT INTO ar_maps (map_id, workspace_id, project_id, world_map_asset_id, format, created_at)
    VALUES ('map1', 'w1', 'p1', 'world1', 'arkit-world-map-v1', '2026-11-04T12:00:00.000Z')`);
  check('maps are immutable and cannot be attached across projects', () => {
    revision('ar1', 'p1', 'w1', 'arWorld', 'map1');
    assert.throws(() => revision('wrong-map', 'p2', 'w1', 'arWorld', 'map1'), /FOREIGN KEY/);
    assert.throws(() => db.exec("UPDATE ar_maps SET format='changed' WHERE map_id='map1'"), /IMMUTABLE_MAP_ARCHIVE/);
    assert.throws(() => revision('uv-with-map', 'p1', 'w1', 'imageUV', 'map1'), /CHECK/);
  });
  check('empty no-map snapshots permit null derived space', () => {
    revision('empty', 'p2', 'w1', null);
    assert.throws(() => revision('ambiguous-space', 'p2', 'w1', null, null, '[{}]'), /CHECK/);
  });
  check('asset locators reject incomplete native/archive combinations', () => {
    assert.throws(() => asset('invalid-locator', 'w1', 'image',
      { locatorKind: 'nativeArchive', mapId: 'map1', part: 'worldMap' }), /CHECK/);
    db.prepare(`INSERT INTO assets
      (asset_id, workspace_id, kind, content_type, byte_size, sha256, locator_kind, native_map_id, native_part, created_at)
      VALUES ('native-world', 'w1', 'worldMap', 'application/octet-stream', 1, ?, 'nativeArchive', 'map1', 'worldMap', ?)`)
      .run('b'.repeat(64), '2026-11-04T12:00:00.000Z');
    assert.throws(() => db.exec("UPDATE assets SET locator_kind=NULL WHERE asset_id='native-world'"), /CHECK/);
  });
  check('invalid local outbox rolls back the complete save transaction', () => {
    assert.throws(() => transaction(() => {
      revision('rolled-back', 'p1');
      db.exec("UPDATE projects SET head_revision_id='rolled-back' WHERE project_id='p1'");
      db.exec(`INSERT INTO sync_operations
        (op_id, workspace_id, project_id, target_revision_id, kind, state, created_at, updated_at)
        VALUES ('op-local', 'w1', 'p1', 'rolled-back', 'upsert', 'pending', '2026-11-04T12:00:00.000Z', '2026-11-04T12:00:00.000Z')`);
    }), /PROJECT_NOT_CLOUD/);
    assert.equal(db.prepare("SELECT head_revision_id FROM projects WHERE project_id='p1'").get().head_revision_id, 'r1');
    assert.equal(db.prepare("SELECT count(*) n FROM lighting_revisions WHERE revision_id='rolled-back'").get().n, 0);
  });
  check('cloud outbox uses a unique operation ID', () => {
    project('cloud1', 'w1', 'cloud');
    const insert = `INSERT INTO sync_operations (op_id, workspace_id, project_id, kind, state, created_at, updated_at)
      VALUES ('op1', 'w1', 'cloud1', 'upsert', 'pending', '2026-11-04T12:00:00.000Z', '2026-11-04T12:00:00.000Z')`;
    db.exec(insert); assert.throws(() => db.exec(insert), /UNIQUE/);
  });
  check('final integrity and foreign key checks pass', () => {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  });
  console.log('Schema PROPOSAL: ' + count + ' checks passed. No user database was opened.');
} finally { db.close(); }
