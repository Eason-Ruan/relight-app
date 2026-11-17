import {test} from 'node:test';
import assert from 'node:assert/strict';
import {runLiveEditorTransition,removeFreshLiveDraft,persistLiveEditorDraft} from '../src/studio/live-editor-transition.ts';

function scenario({dirty = false, saveResult = 'saved'} = {}) {
  const calls = [];
  const options = {intent:{kind:'history',revisionId:'older'},
    prepare:async () => {calls.push('prepare');},
    hasChanges:() => dirty,
    save:async () => {calls.push('save'); return saveResult;},
    execute:async intent => {calls.push(intent);},
  };
  return {calls,options};
}
test('clean saved projects with lamps leave or restore directly after gesture settlement', async () => {
  for (const intent of [{kind:'back'}, {kind:'history',revisionId:'old'}]) {
    const {calls,options} = scenario();
    assert.equal(await runLiveEditorTransition({...options,intent}), 'complete');
    assert.deepEqual(calls,['prepare',intent]);
  }
});
test('dirty lighting or name opens a decision without changing the active version', async () => {
  const {calls,options} = scenario({dirty:true});
  assert.equal(await runLiveEditorTransition(options),'confirm');
  assert.deepEqual(calls,['prepare']);
});
test('dirty check observes an unfinished gesture settled by prepare', async () => {
  const {calls,options} = scenario(); let gestureDirty = false;
  options.prepare = async () => {calls.push('gesture'); gestureDirty = true;};
  options.hasChanges = () => gestureDirty;
  assert.equal(await runLiveEditorTransition(options),'confirm');
  assert.deepEqual(calls,['gesture']);
});
test('save decision saves before the exact originally requested historical version', async () => {
  const {calls,options} = scenario({dirty:true});
  assert.equal(await runLiveEditorTransition({...options,choice:'save'}),'complete');
  assert.deepEqual(calls,['prepare','save',options.intent]);
});
test('failed capture or name persistence keeps the current version and pending decision', async () => {
  const {calls,options} = scenario({dirty:true,saveResult:null});
  assert.equal(await runLiveEditorTransition({...options,choice:'save'}),'blocked');
  assert.deepEqual(calls,['prepare','save']);
  options.save = async () => {throw new Error('name save failed');};
  await assert.rejects(runLiveEditorTransition({...options,choice:'save'}),/name save failed/);
  assert.equal(calls.includes(options.intent),false);
});
test('discard switches directly; continue keeps editing', async () => {
  for (const choice of ['discard','continue']) {
    const {calls,options} = scenario({dirty:true});
    assert.equal(await runLiveEditorTransition({...options,choice}),choice === 'discard' ? 'complete' : 'continue');
    assert.deepEqual(calls,choice === 'discard' ? [options.intent] : []);
  }
});
test('failed settlement allows explicit discard and blocks saving', async () => {
  const {calls,options} = scenario({dirty:true});
  options.prepare = async () => {throw new Error('native gesture failed');};
  assert.equal(await runLiveEditorTransition(options),'confirm');
  await assert.rejects(runLiveEditorTransition({...options,choice:'save'}),/native gesture failed/);
  assert.deepEqual(calls,[]);
  assert.equal(await runLiveEditorTransition({...options,choice:'discard'}),'complete');
  assert.deepEqual(calls,[options.intent]);
});
test('all save entry points persist a trimmed name before returning a pinned revision', async () => {
  const calls = [];
  const revision = await persistLiveEditorDraft({name:'  窗边人像  ', projectName:'旧名称',capture:async () => {calls.push('capture');return 'rev-2';},rename:async name => {calls.push(name);}});
  assert.equal(revision,'rev-2'); assert.deepEqual(calls,['capture','窗边人像']);
  await assert.rejects(persistLiveEditorDraft({name:' ',projectName:'旧名称',capture:async () => {throw new Error('must not capture');},rename:async () => {}}),/请输入项目名称/);
});
test('capture failure does not rename, and rename failure prevents export or transition', async () => {
  let renamed = false;
  assert.equal(await persistLiveEditorDraft({name:'新名称',projectName:'旧名称',capture:async () => null,rename:async () => {renamed = true;}}),null);
  assert.equal(renamed,false);
  await assert.rejects(persistLiveEditorDraft({name:'新名称',projectName:'旧名称',capture:async () => 'saved',rename:async () => {throw new Error('metadata unavailable');}}),/metadata unavailable/);
});
test('discard removes only an explicitly fresh camera draft with no head or revisions', async () => {
  for (const sample of [
    {fresh:true,project:{},history:false,removed:true},
    {fresh:false,project:{},history:false,removed:false},
    {fresh:true,project:{headRevisionId:'saved'},history:false,removed:false},
    {fresh:true,project:{},history:true,removed:false},
    {fresh:true,project:{sourceAssetId:'photo'},history:false,removed:false},
  ]) {
    let removed = false;
    await removeFreshLiveDraft({fresh:sample.fresh,read:async () => sample.project,hasRevisions:async () => sample.history,remove:async () => {removed = true;}});
    assert.equal(removed,sample.removed);
  }
});
test('failed fresh-draft cleanup propagates so the screen stays open to retry', async () => {
  await assert.rejects(removeFreshLiveDraft({fresh:true,read:async () => ({}),hasRevisions:async () => false,remove:async () => {throw new Error('storage unavailable');}}),/storage unavailable/);
});
