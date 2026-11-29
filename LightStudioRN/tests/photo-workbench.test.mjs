import {test} from 'node:test';
import assert from 'node:assert/strict';
import {copyPhotoLights,rollbackLightTransaction,trialPhotoGroup,photoHeight,photoVFromHeight,samePhotoLighting,resolveCapturedPhotoRevision} from '../src/studio/photo-workbench-state.ts';
const lamp = (id, enabled = true) => ({id, kind:'area', u:.2, v:.3, zPreview:1, intensity:.8, rgb:[1,.8,.6], enabled});
test('cancel new lamp and preset trial restores the unsaved baseline and selection', () => {
 const baseline={lights:[lamp('existing')],selectedId:'existing',dirty:true};
 const transaction={kind:'new',baseline};
 assert.deepEqual(rollbackLightTransaction([...baseline.lights,lamp('trial')],transaction),baseline);
});
test('single lamp cancel restores its entry baseline without reverting another lamp', () => {
 const baseline={lights:[lamp('one'),lamp('two')],selectedId:'one',dirty:true};
 const current=baseline.lights.map(light=>({...light,intensity:2}));
 const restored=rollbackLightTransaction(current,{kind:'edit',lightId:'one',baseline});
 assert.equal(restored.lights[0].intensity,.8); assert.equal(restored.lights[1].intensity,2);
 assert.equal(restored.dirty,true);
});
test('group previews replace temporarily and append once from baseline; cancel restores all', () => {
 const baseline={lights:[lamp('original')],selectedId:'original',dirty:true};
 const group=[lamp('group')];
 assert.equal(trialPhotoGroup(baseline.lights,group,'replace','r').length,1);
 const append=trialPhotoGroup(baseline.lights,group,'append','a');
 assert.equal(append.length,2);assert.notEqual(append[1].id,group[0].id);
 assert.deepEqual(rollbackLightTransaction(append,{kind:'group',baseline}),baseline);
});
test('append enforces eight enabled lamps without truncating legacy disabled lamps', () => {
 const old=Array.from({length:10},(_,i)=>lamp(String(i),i<7));
 assert.equal(trialPhotoGroup(old,[lamp('new')],'append','a').length,11);
 assert.throws(()=>trialPhotoGroup(old,[lamp('a'),lamp('b')],'append','b'),/8/);
 assert.equal(copyPhotoLights(Array.from({length:12},(_,i)=>lamp(String(i)))).length,12);
});
test('height control increases upward and round trips image coordinates',()=>{
 assert.equal(photoVFromHeight(.8),1-.8);
 assert.ok(photoVFromHeight(.8)<photoVFromHeight(.2));
 assert.ok(Math.abs(photoVFromHeight(photoHeight(.3))-.3)<1e-10);
});

test('legacy replacement group keeps every lamp for explicit enabled selection', () => {
 const old=Array.from({length:12},(_,i)=>lamp(String(i)));
 const trial=trialPhotoGroup([lamp('scene')],old,'replace','legacy');
 assert.equal(trial.length,12); assert.equal(trial.filter(light=>light.enabled!==false).length,12);
});

test('cancel a lamp keeps another lamp change marked unsaved', () => {
 const baseline={lights:[lamp('one'),lamp('two')],selectedId:'one',dirty:false};
 const current=[{...lamp('one'),intensity:3},{...lamp('two'),intensity:2}];
 const restored=rollbackLightTransaction(current,{kind:'edit',lightId:'one',baseline});
 assert.equal(restored.dirty,true); assert.equal(restored.lights[0].intensity,.8); assert.equal(restored.lights[1].intensity,2);
});

test('next/export drains a delayed native capture even when saved UI was clean', async () => {
 const saved={lights:[lamp('one')],ambientExposure:.5};
 const final={lights:[{...lamp('one'),u:.9}],ambientExposure:.5};
 const nativeSnapshot={lastGesture:'complete'};
 let finishCapture;const commits=[];
 const pending=resolveCapturedPhotoRevision({savedRevisionId:'old',capture:()=>new Promise(resolve=>{finishCapture=resolve;}),readSavedLighting:async()=>saved,commit:async snapshot=>{commits.push(snapshot);return 'new';}});
 assert.equal(commits.length,0);
 finishCapture({snapshot:nativeSnapshot,lighting:final});
 assert.deepEqual(await pending,{revisionId:'new',snapshot:nativeSnapshot,created:true});
 assert.deepEqual(commits,[nativeSnapshot]);
});
test('unchanged lighting reuses the committed revision after capture, including defaults and float noise', async () => {
 const saved={lights:[lamp('one')]};
 const captured={lights:[{...lamp('one'),enabled:true,u:.200000002,orientationQuat:[0,0,0,-1],areaWidth:.3,areaHeight:.2,softness:.5}],ambientExposure:.5};
 assert.equal(samePhotoLighting(saved,captured),true);
 let captures=0;
 const result=await resolveCapturedPhotoRevision({savedRevisionId:'head',capture:async()=>{captures++;return {snapshot:'capture',lighting:captured};},readSavedLighting:async()=>saved,commit:async()=>{throw Error('unchanged lighting must not create a revision');}});
 assert.equal(captures,1);assert.equal(result.revisionId,'head');assert.equal(result.created,false);
 assert.equal(samePhotoLighting(saved,{...captured,ambientExposure:.6}),false);
});
test('explicit save retains its force-commit semantics', async () => {
 const lighting={lights:[lamp('one')]};
 const result=await resolveCapturedPhotoRevision({savedRevisionId:'head',forceCommit:true,capture:async()=>({snapshot:'capture',lighting}),readSavedLighting:async()=>lighting,commit:async()=> 'new'});
 assert.equal(result.revisionId,'new');assert.equal(result.created,true);
});

test('cylinder-only edits and template source changes create a new photo revision',async()=>{
 const cylinder={space:'imageUV',center:{x:0,y:0,z:1},diameter:.6,height:1.5,yaw:0};
 const placement={presetRevisionId:'template-v1',cylinder,lightIds:['key'],sourceLightIds:['source-key']};
 const saved={lights:[lamp('key')],ambientExposure:.5,templatePlacements:[placement],sourcePresetRevisionId:'template-v1'};
 for(const changed of [
  {...saved,templatePlacements:[{...placement,cylinder:{...cylinder,height:2}}]},
  {...saved,sourcePresetRevisionId:'template-v2'},
 ]){
  assert.equal(samePhotoLighting(saved,changed),false);
  let committed=0;
  const result=await resolveCapturedPhotoRevision({savedRevisionId:'head',capture:async()=>({snapshot:'new-capture',lighting:changed}),readSavedLighting:async()=>saved,commit:async()=>{committed++;return 'new-revision';}});
  assert.equal(result.revisionId,'new-revision');assert.equal(committed,1);
 }
});
