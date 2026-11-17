import schema1 from './schema-v1.json';
import schema2 from './schema-v2.json';
import schema3 from './schema-v3.json';
import schema4 from './schema-v4.json';
import { BusinessError } from '../../core/models/errors';
import type { SqlConnection } from './SqlDatabase';
import { SqlDatabase } from './SqlDatabase';
export interface Migration { version: number; sql: string }
export const migrations: readonly Migration[] = [{ version: 1, sql: schema1 },{ version: 2, sql: schema2 },{ version: 3, sql: schema3 },{ version: 4, sql: schema4 },
  {version: 5, sql: 'ALTER TABLE lighting_revisions ADD COLUMN ambient_exposure REAL CHECK(ambient_exposure BETWEEN 0 AND 1.2);'},
  {version:6,sql:`ALTER TABLE preset_revisions ADD COLUMN cylinder_template_json TEXT CHECK(cylinder_template_json IS NULL OR (json_valid(cylinder_template_json) AND json_type(cylinder_template_json)='object'));
ALTER TABLE lighting_revisions ADD COLUMN template_placements_json TEXT CHECK(template_placements_json IS NULL OR (json_valid(template_placements_json) AND json_type(template_placements_json)='array'));`}];
export async function migrate(db: SqlDatabase, plan: readonly Migration[] = migrations): Promise<void> {
  await db.read(c => c.exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;'));
  await db.transaction(async c => {
    const current = (await c.get<{ user_version: number }>('PRAGMA user_version'))!.user_version;
    const latest = plan.at(-1)?.version ?? 0;
    if (current > latest) throw new BusinessError('UNSUPPORTED_SCHEMA_VERSION', `Database was created by a newer application (schema ${current} > ${latest}).`);
    for (const migration of plan) {
      if (migration.version <= current) continue;
      if (migration.version !== (await c.get<{ user_version: number }>('PRAGMA user_version'))!.user_version + 1) {
        throw new BusinessError('INVALID_INPUT', 'Migration versions must be consecutive.');
      }
      await c.exec(migration.sql);
      await c.exec('PRAGMA user_version=' + migration.version);
    }
  });
}
export async function ensureWorkspace(c: SqlConnection, id: () => string, now: () => string): Promise<string> {
  const row = await c.get<{ workspace_id: string }>('SELECT workspace_id FROM workspaces WHERE account_user_id IS NULL ORDER BY created_at,workspace_id LIMIT 1');
  if (row) return row.workspace_id;
  const workspaceId = id();
  await c.run('INSERT INTO workspaces(workspace_id,label,created_at) VALUES(?,?,?)', [workspaceId, '本机工作区', now()]);
  return workspaceId;
}
