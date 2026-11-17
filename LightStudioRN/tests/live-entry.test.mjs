import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createAuthorizedLiveProject,createLiveEntryFocus} from '../src/studio/live-entry.ts';

test('denied camera consent never creates a project', async () => {
  const id = await createAuthorizedLiveProject({granted:false,isActive:()=>true,create:async()=>{throw Error('must not create');},remove:async()=>{throw Error('must not remove');}});
  assert.equal(id,null);
});
test('leaving while permission is pending never creates a project', async () => {
  const id = await createAuthorizedLiveProject({granted:true,isActive:()=>false,create:async()=>{throw Error('must not create');},remove:async()=>{throw Error('must not remove');}});
  assert.equal(id,null);
});
test('leaving during project creation removes the unused project', async () => {
  let active=true;
  const removed=[];
  const id=await createAuthorizedLiveProject({granted:true,isActive:()=>active,create:async()=>{active=false;return 'camera-project';},remove:async id=>{removed.push(id);}});
  assert.equal(id,null);
  assert.deepEqual(removed,['camera-project']);
});
test('granted consent passes the new project to the active editor', async () => {
  let creations=0;
  const id=await createAuthorizedLiveProject({granted:true,isActive:()=>true,create:async()=>{creations++;return 'camera-project';},remove:async()=>{throw Error('must not remove');}});
  assert.equal(id,'camera-project');
  assert.equal(creations,1);
});

test('native back blur cancels pending creation before the mounted screen can redirect', async () => {
  const focus=createLiveEntryFocus();
  const removed=[];
  const navigated=[];
  let finishCreation;
  const pending=createAuthorizedLiveProject({granted:true,isActive:focus.isActive,create:()=>new Promise(resolve=>{finishCreation=resolve;}),remove:async id=>{removed.push(id);}}).then(id=>{if(id&&focus.isActive())navigated.push(id);});
  // Focus cleanup runs on native back even when the transition keeps the component mounted.
  focus.cancel();
  const laterFocus=createLiveEntryFocus();
  finishCreation('abandoned-camera');
  await pending;
  assert.deepEqual(removed,['abandoned-camera']);
  assert.deepEqual(navigated,[]);
  assert.equal(focus.isActive(),false);
  assert.equal(laterFocus.isActive(),true);
});
test('returning from Settings can continue the focused permission attempt', async () => {
  const focus=createLiveEntryFocus();
  let creations=0;
  const options={isActive:focus.isActive,create:async()=>{creations++;return 'allowed-in-settings';},remove:async()=>{throw Error('must not remove');}};
  assert.equal(await createAuthorizedLiveProject({...options,granted:false}),null);
  // Going to Settings changes AppState, without blurring this route in the navigator.
  assert.equal(focus.isActive(),true);
  const id=await createAuthorizedLiveProject({...options,granted:true});
  assert.equal(id,'allowed-in-settings');
  assert.equal(creations,1);
  focus.cancel(); // Successful handoff retires the attempt before replacing the route.
  assert.equal(await createAuthorizedLiveProject({...options,granted:true}),null);
  assert.equal(creations,1);
});
