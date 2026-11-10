import { describe, expect, it } from 'vitest';
import { BusinessError } from '../../core/models/errors';
import type { SceneReferenceDTO } from '../../core/models/lighting';
import { adaptNativeSnapshot } from '../../infrastructure/native/NativeSnapshotAdapter';
import { createMockBusinessServices, missingReferenceTranslationStub } from './mockServices';
import { FIXTURE_TIME, imageAssetFixture, imageSnapshotFixture, nativeCaptureFixture, presetFixture, workspaceFixture } from './fixtures';

function setup() { return createMockBusinessServices({ workspace: workspaceFixture(), now: () => FIXTURE_TIME }); }
async function imageProject() {
  const s = setup(), sourceAsset = await s.assets.registerPrepared(imageAssetFixture());
  const p = await s.projects.create({ workspaceId: workspaceFixture().workspaceId, name: 'Portrait', sourceAsset, syncMode: 'localOnly' });
  return { s, p };
}
const ref: SceneReferenceDTO = { space: 'imageUV', originUV: { u: 0.5, v: 0.5 }, orientationQuat: [0, 0, 0, 1], uvPerUnit: 0.1, zPreviewPerUnit: 1 };

describe('memory-only contract examples (no persistence or engine claims)', () => {
  it('supports signed-out creation and detects missing persistent-asset registration', async () => {
    const s = setup();
    expect((await s.workspaces.getCurrent()).accountUserId).toBeUndefined();
    const p = await s.projects.create({ workspaceId: workspaceFixture().workspaceId, name: 'Empty', syncMode: 'localOnly' });
    expect(p.headRevisionId).toBeUndefined();
    await expect(s.projects.create({ ...p, sourceAsset: imageAssetFixture().metadata })).rejects.toMatchObject({ code: 'ASSET_UNAVAILABLE' });
    await expect(s.projects.create({ ...p, name: '   ' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('copies stored inputs and outputs so callers cannot overwrite history', async () => {
    const { s, p } = await imageProject(), input = imageSnapshotFixture();
    const revisionId = await s.projects.commitRevision(p.projectId, null, input);
    input.lights[0].intensityScale = 10;
    const saved = await s.projects.getRevision(revisionId);
    expect(saved.lights[0].intensityScale).toBe(0.6);
    saved.lights[0].intensityScale = 20;
    expect((await s.projects.getRevision(revisionId)).lights[0].intensityScale).toBe(0.6);
  });
  it('allows exactly one concurrent writer using the same expected head', async () => {
    const { s, p } = await imageProject();
    const results = await Promise.allSettled([
      s.projects.commitRevision(p.projectId, null, imageSnapshotFixture()),
      s.projects.commitRevision(p.projectId, null, imageSnapshotFixture(0.9)),
    ]);
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find(r => r.status === 'rejected');
    expect(rejected?.status === 'rejected' && rejected.reason).toMatchObject({ code: 'HEAD_CONFLICT' });
    expect((await s.projects.listRevisions(p.projectId)).items).toHaveLength(1);
  });
  it('rejects stale heads and bad snapshots without advancing history or notifying', async () => {
    const { s, p } = await imageProject(), seen: unknown[] = [];
    const off = s.projects.observe(p.projectId, value => seen.push(value));
    const first = await s.projects.commitRevision(p.projectId, null, imageSnapshotFixture());
    await expect(s.projects.commitRevision(p.projectId, null, imageSnapshotFixture())).rejects.toMatchObject({ code: 'HEAD_CONFLICT' });
    const invalid = imageSnapshotFixture(-1);
    await expect(s.projects.commitRevision(p.projectId, first, invalid)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    expect((await s.projects.get(p.projectId)).headRevisionId).toBe(first);
    expect((await s.projects.listRevisions(p.projectId)).items).toHaveLength(1);
    expect(seen).toHaveLength(2); off(); off();
  });
  it('restores through a read-only plan then a new commit, keeping both old versions', async () => {
    const { s, p } = await imageProject();
    const first = await s.projects.commitRevision(p.projectId, null, imageSnapshotFixture());
    const second = await s.projects.commitRevision(p.projectId, first, imageSnapshotFixture(0.9));
    const plan = await s.projects.prepareRestore(p.projectId, first);
    expect(plan).toMatchObject({ expectedHead: second, sourceRevisionId: first, requiresRelocalization: false });
    expect((await s.projects.get(p.projectId)).headRevisionId).toBe(second);
    const third = await s.projects.commitRevision(p.projectId, plan.expectedHead, plan.snapshot);
    expect((await s.projects.getRevision(third)).parentRevisionId).toBe(second);
    expect((await s.projects.getRevision(first)).lights[0].intensityScale).toBe(0.6);
    expect((await s.projects.listRevisions(p.projectId)).items).toHaveLength(3);
  });
  it('paginates ties deterministically and rejects cross-query or malformed cursors', async () => {
    const { s, p } = await imageProject();
    let head: string | null = null;
    for (let i = 0; i < 3; i++) head = await s.projects.commitRevision(p.projectId, head, imageSnapshotFixture(i));
    const first = await s.projects.listRevisions(p.projectId, undefined, 2);
    const next = await s.projects.listRevisions(p.projectId, first.nextCursor, 2);
    expect(new Set([...first.items, ...next.items].map(r => r.revisionId)).size).toBe(3);
    expect(next.nextCursor).toBeUndefined();
    await expect(s.projects.list(p.workspaceId, first.nextCursor)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(s.projects.listRevisions(p.projectId, '%')).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(s.projects.list(p.workspaceId, undefined, 0)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    const q = await s.projects.create({ workspaceId: p.workspaceId, name: 'Other', sourceAsset: imageAssetFixture().metadata, syncMode: 'localOnly' });
    await expect(s.projects.prepareRestore(q.projectId, first.items[0].revisionId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('enforces workspace scope for list, create and prepared assets', async () => {
    const { s, p } = await imageProject();
    await expect(s.projects.list('other-workspace')).rejects.toMatchObject({ code: 'WORKSPACE_MISMATCH' });
    await expect(s.projects.create({ ...p, workspaceId: 'other-workspace' })).rejects.toMatchObject({ code: 'WORKSPACE_MISMATCH' });
    const foreign = imageAssetFixture(); foreign.metadata.workspaceId = 'other-workspace';
    await expect(s.assets.registerPrepared(foreign)).rejects.toMatchObject({ code: 'WORKSPACE_MISMATCH' });
    const other = createMockBusinessServices({ workspace: { ...workspaceFixture(), workspaceId: 'other-workspace' } });
    await expect(other.projects.get(p.projectId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('publishes committed deletion, allows unsubscribe and isolates faulty observers', async () => {
    const { s, p } = await imageProject(), values: unknown[] = [];
    const off = s.projects.observe(p.projectId, v => values.push(v));
    s.projects.observe(p.projectId, () => { throw new Error('view exception'); });
    await s.projects.updateMetadata(p.projectId, { name: 'Updated' });
    expect(values).toHaveLength(2); off(); off();
    await s.projects.remove(p.projectId);
    expect(values).toHaveLength(2);
    expect((await s.projects.list(p.workspaceId)).projects).toHaveLength(0);
    await expect(s.projects.get(p.projectId)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    let deleted: unknown = undefined; s.projects.observe(p.projectId, v => { deleted = v; });
    expect(deleted).toBeNull();
  });
  it('requires map registration and matching references before committing AR snapshots', async () => {
    const s = setup(), p = await s.projects.create({ workspaceId: workspaceFixture().workspaceId, name: 'AR', syncMode: 'localOnly' });
    const { capture, prepared } = nativeCaptureFixture(p.projectId);
    const snapshot = adaptNativeSnapshot(capture, prepared, { workspaceId: p.workspaceId, projectId: p.projectId, expectedDraftSeq: 3, expectedStateRevision: 7 });
    await expect(s.projects.commitRevision(p.projectId, null, snapshot)).rejects.toMatchObject({ code: 'MAP_NOT_READY' });
    await s.assets.registerPrepared(prepared.worldMap); await s.assets.registerPrepared(prepared.preview!);
    await s.projects.registerMap(prepared.map);
    const revisionId = await s.projects.commitRevision(p.projectId, null, snapshot);
    const plan = await s.projects.prepareRestore(p.projectId, revisionId);
    expect(plan.requiresRelocalization).toBe(true); expect(plan.map?.mapId).toBe(capture.mapId);
    await expect(s.projects.registerMap({ ...prepared.map, format: 'changed' })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(s.assets.remove(prepared.map.worldMapAssetId)).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('does not overwrite registered metadata and rejects temporary/local path misuse', async () => {
    const s = setup(), input = imageAssetFixture();
    await s.assets.registerPrepared(input);
    expect(await s.assets.registerPrepared({ ...input, metadata: { ...input.metadata } })).toEqual(input.metadata);
    await expect(s.assets.registerPrepared({ ...input, metadata: { ...input.metadata, byteSize: 0 } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
    await expect(s.assets.registerPrepared({ ...input, locator: { kind: 'relativePath', relativePath: '../temp.jpg' } })).rejects.toMatchObject({ code: 'INVALID_INPUT' });
  });
  it('imports personal template IDs without editing a project or the external template', async () => {
    const { s, p } = await imageProject(), input = presetFixture();
    const a = await s.presets.importRevision(input), b = await s.presets.importRevision(input);
    expect(a.presetRevisionId).not.toBe(input.presetRevisionId); expect(a.presetId).not.toBe(b.presetId);
    expect((await s.presets.listRevisions(a.presetId)).items).toHaveLength(1);
    expect((await s.projects.get(p.projectId)).headRevisionId).toBeUndefined();
    expect((await s.presets.listMine(p.workspaceId)).presets).toHaveLength(2);
  });
  it('returns missingReference without creating a preset and refuses fake spatial success', async () => {
    const { s, p } = await imageProject();
    const r = await s.projects.commitRevision(p.projectId, null, imageSnapshotFixture());
    expect(await s.presets.saveFromLightingRevision(r, null)).toEqual({ status: 'missingReference', missing: ['subject', 'scale'] });
    expect((await s.presets.listMine(p.workspaceId)).presets).toHaveLength(0);
    await expect(s.presets.saveFromLightingRevision(r, ref)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect(() => s.lightTranslation.resolve(presetFixture(), { projectId: p.projectId, space: 'imageUV', reference: ref,
      capabilities: { maxLights: 1, supportedSpaces: ['imageUV'], supportedColorModes: ['rgb'], orientationSupported: false } })).toThrow(BusinessError);
  });
  it('validates a translator result before adding it to the personal library', async () => {
    const s = createMockBusinessServices({ workspace: workspaceFixture(), now: () => FIXTURE_TIME,
      translation: { ...missingReferenceTranslationStub, extract: () => ({ status: 'resolved', value: presetFixture().lightIntents }) } });
    const sourceAsset = await s.assets.registerPrepared(imageAssetFixture());
    const p = await s.projects.create({ workspaceId: sourceAsset.workspaceId, name: 'Portrait', sourceAsset, syncMode: 'localOnly' });
    const r = await s.projects.commitRevision(p.projectId, null, imageSnapshotFixture());
    expect((await s.presets.saveFromLightingRevision(r, ref)).status).toBe('resolved');
    expect((await s.presets.listMine(p.workspaceId)).presets).toHaveLength(1);
  });
  it('refuses unsupported file/cloud work instead of returning fabricated success', async () => {
    const s = setup();
    await expect(s.assets.importToPersistentStorage('file:///temp', { workspaceId: workspaceFixture().workspaceId, kind: 'image', contentType: 'image/jpeg' })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(s.assets.resolveLocalUri('anything')).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(s.assets.upload('anything')).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    await expect(s.projects.create({ workspaceId: workspaceFixture().workspaceId, name: 'Cloud', syncMode: 'cloud' })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' });
    expect((await setup().projects.list(workspaceFixture().workspaceId)).projects).toHaveLength(0);
  });
});
