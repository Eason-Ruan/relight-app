import assert from 'node:assert/strict';
import test from 'node:test';
import { pullCloudProjects } from '../src/studio/cloud-download.ts';

const record = (id, version) => ({ remoteVersion: version, document: { project: { projectId: id }, assets: [] } });
const notFound = Object.assign(new Error('missing'), { code: 'NOT_FOUND' });

test('automatic download preserves pending and local-only projects, and skips unchanged versions', async () => {
  const pulled = [];
  const cursors = [];
  const scope = {
    workspace: { workspaceId: 'account-one' },
    syncQueue: {
      listPending: async () => [{ projectId: 'pending' }],
      status: async (id) => {
        if (id === 'unchanged') return { state: 'synced', remoteVersion: 'v1' };
        if (id === 'local') return { state: 'localOnly', remoteVersion: null };
        throw notFound;
      },
    },
  };
  const services = {
    client: {
      listProjects: async (cursor) => {
        cursors.push(cursor);
        return cursor
          ? { projects: [record('new', 'v2')] }
          : { projects: [record('pending', 'v2'), record('unchanged', 'v1'), record('local', 'v2')], nextCursor: 'next' };
      },
    },
    sync: { pull: async (id) => pulled.push(id) },
  };

  assert.equal(await pullCloudProjects(scope, services, () => {}), 1);
  assert.deepEqual(pulled, ['new']);
  assert.deepEqual(cursors, [undefined, 'next']);
});

test('a concurrent edit is skipped while unrelated cloud projects continue', async () => {
  const pulled = [];
  const scope = {
    workspace: { workspaceId: 'account-one' },
    syncQueue: { listPending: async () => [], status: async () => { throw notFound; } },
  };
  const services = {
    client: { listProjects: async () => ({ projects: [record('editing', 'v2'), record('safe', 'v2')] }) },
    sync: { pull: async (id) => {
      pulled.push(id);
      if (id === 'editing') throw Object.assign(new Error('changed'), { code: 'HEAD_CONFLICT' });
    } },
  };

  assert.equal(await pullCloudProjects(scope, services, () => {}), 1);
  assert.deepEqual(pulled, ['editing', 'safe']);
});

test('download stops when the signed-in account changes', async () => {
  const scope = {
    workspace: { workspaceId: 'account-one' },
    syncQueue: { listPending: async () => [], status: async () => { throw notFound; } },
  };
  const services = {
    client: { listProjects: async () => ({ projects: [record('remote', 'v1')] }) },
    sync: { pull: async () => assert.fail('project must not be pulled for the old account') },
  };
  let checks = 0;
  await assert.rejects(
    pullCloudProjects(scope, services, () => { if (++checks === 2) throw new Error('account changed'); }),
    /account changed/,
  );
});
