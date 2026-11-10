import { BusinessError } from '../../core/models/errors';
import { adaptNativeSnapshot } from '../../infrastructure/native/NativeSnapshotAdapter';
import { createMockBusinessServices } from './mockServices';
import { FIXTURE_TIME, imageAssetFixture, imageSnapshotFixture, nativeCaptureFixture, presetFixture, workspaceFixture } from './fixtures';

/** Callable without React Native, Expo host, SQLite, model weights or networking. */
export async function runBusinessExample(log: (line: string) => void = console.log): Promise<void> {
  log('MOCK ONLY: memory records, synthetic media/native snapshot, no file/native/cloud access.');
  const services = createMockBusinessServices({ workspace: workspaceFixture(), now: () => FIXTURE_TIME });
  const workspace = await services.workspaces.getCurrent();
  const sourceAsset = await services.assets.registerPrepared(imageAssetFixture());
  const project = await services.projects.create({ workspaceId: workspace.workspaceId,
    name: 'Image example', sourceAsset, syncMode: 'localOnly' });
  const first = await services.projects.commitRevision(project.projectId, null, imageSnapshotFixture());
  const second = await services.projects.commitRevision(project.projectId, first, imageSnapshotFixture(0.9));
  log('Saved image revisions: ' + first + ' -> ' + second);
  try {
    await services.projects.commitRevision(project.projectId, first, imageSnapshotFixture(1));
    throw new Error('Expected stale-head conflict.');
  } catch (error) {
    if (!(error instanceof BusinessError) || error.code !== 'HEAD_CONFLICT') throw error;
    log('Expected error: ' + JSON.stringify(error.toDTO()));
  }
  const plan = await services.projects.prepareRestore(project.projectId, first);
  log('Restore plan is read-only; head remains ' + (await services.projects.get(project.projectId)).headRevisionId);
  // Mock-only stand-in for an actual apply/capture. It does not prove native restoration.
  const third = await services.projects.commitRevision(project.projectId, plan.expectedHead, plan.snapshot);
  log('Mock recapture committed as NEW revision: ' + third);
  const imported = await services.presets.importRevision(presetFixture(), { name: 'Key light example' });
  log('Imported personal preset version: ' + imported.presetRevisionId);
  const result = services.lightTranslation.resolve(imported, { projectId: project.projectId,
    space: 'imageUV', reference: null, capabilities: { maxLights: 1, supportedSpaces: ['imageUV'],
      supportedColorModes: ['rgb'], orientationSupported: false } });
  log('Expected translation result: ' + JSON.stringify(result));
  const arProject = await services.projects.create({ workspaceId: workspace.workspaceId, name: 'AR example', syncMode: 'localOnly' });
  const { capture, prepared } = nativeCaptureFixture(arProject.projectId);
  const snapshot = adaptNativeSnapshot(capture, prepared, { workspaceId: workspace.workspaceId,
    projectId: arProject.projectId, expectedDraftSeq: 3, expectedStateRevision: 7 });
  await services.assets.registerPrepared(prepared.worldMap);
  if (prepared.preview) await services.assets.registerPrepared(prepared.preview);
  await services.projects.registerMap(prepared.map);
  const arRevision = await services.projects.commitRevision(arProject.projectId, null, snapshot);
  log('Synthetic native snapshot adapted/registered: ' + arRevision + '; no local URI in business payload.');
  log('Example complete. Factory restart loses memory records; real persistence is Milestone II.');
}
