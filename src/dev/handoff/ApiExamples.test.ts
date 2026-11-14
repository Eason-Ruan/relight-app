/** Replays the exact JSON handoff examples. Authentication exchange alone is a test double. */
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {mkdtempSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import cases from '../../../docs/api/examples/cloud-v1-cases.json';
import {CloudService} from '../../../server/CloudService';
import {createCloudServer} from '../../../server/http';
import type {CloudCredential} from '../../features/cloud/models/contracts';

const root = mkdtempSync(join(process.env.TEMP ?? tmpdir(), 'relight-api-examples-'));
const service = new CloudService({databasePath: join(root, 'cloud.sqlite'), objectsPath: join(root, 'objects'),
  verifyApple: async (token, nonce) => {
    const [sub, supplied] = token.split('|'); if (!sub || supplied !== nonce) throw new Error('Test identity rejected');
    return {sub};
  }});
const logs: {requestId: string; method: string; status: number; code?: string}[] = [];
const http = createCloudServer(service, entry => logs.push(entry));
let origin = '';
const identities = new Map<string, CloudCredential>();
const bodies = new Map<string, unknown>(), results = new Map<string, unknown>();

beforeAll(async () => {
  await new Promise<void>(resolve => http.listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + (http.address() as {port: number}).port;
  for (const sub of ['alice', 'bob']) {
    const challenge = service.challenge();
    identities.set(sub, await service.signIn({challengeId: challenge.challengeId, identityToken: sub + '|' + challenge.nonce}));
  }
});
afterAll(async () => {
  http.closeAllConnections(); await new Promise<void>(resolve => http.close(() => resolve())); service.db.close();
  rmSync(root, {recursive: true, force: true});
});

describe.sequential('documented API requests and expected results', () => {
  for (const sample of cases.cases) it(sample.id, async () => {
    const identity = identities.get(sample.identity);
    const material = 'repeatBody' in sample ? bodies.get(sample.repeatBody!) : 'body' in sample ? sample.body : undefined;
    const body = material === undefined ? undefined : JSON.parse(JSON.stringify(material).replaceAll('$workspaceId', identity!.workspaceId));
    if (body) bodies.set(sample.id, body);
    const headers: Record<string, string> = {};
    if (identity) headers.Authorization = 'Bearer ' + identity.token;
    if (body) headers['Content-Type'] = 'application/json';
    if ('rawBody' in sample) headers['Content-Type'] = 'application/octet-stream';
    const response = await fetch(origin + sample.path, {method: sample.method, headers,
      body: 'rawBody' in sample ? sample.rawBody : body ? JSON.stringify(body) : undefined});
    expect(response.status).toBe(sample.expectedStatus);
    const requestId = response.headers.get('X-Request-Id'); expect(requestId).toBeTruthy();
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    if ('expectedText' in sample) expect(await response.text()).toBe(sample.expectedText);
    else {
      const result = await response.json(); results.set(sample.id, result);
      if ('expectedCode' in sample) {
        expect(result).toMatchObject({error: {code: sample.expectedCode}, requestId});
        expect(logs.find(entry => entry.requestId === requestId)?.code).toBe(sample.expectedCode);
      }
      if ('expectedReceipt' in sample) expect(result.status).toBe(sample.expectedReceipt);
      if ('sameReceiptAs' in sample) expect(result).toEqual(results.get(sample.sameReceiptAs!));
    }
    expect(logs.find(entry => entry.requestId === requestId)).toMatchObject({method: sample.method, status: sample.expectedStatus});
    const log = JSON.stringify(logs);
    for (const identity of identities.values()) expect(log).not.toContain(identity.token);
    expect(log).not.toContain('Bearer'); expect(log).not.toContain('Example project');
  });
});
