import {describe,expect,it,vi} from 'vitest';
import {PresetLibraryViewModel} from './PresetLibraryViewModel';
import {createMockBusinessServices} from '../../dev/business/mockServices';
import {presetFixture,workspaceFixture} from '../../dev/business/fixtures';
import type {PresetRepository} from './models/contracts';
const settle=async()=>{for(let i=0;i<20;i++)await Promise.resolve();};
function deferred<T>(){let resolve!:(v:T)=>void;let reject!:(e:unknown)=>void;const promise=new Promise<T>((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};}
function harness(repository?:Partial<PresetRepository>){
  const mock=createMockBusinessServices({workspace:workspaceFixture()}),listeners=new Set<()=>void>();
  const vm=new PresetLibraryViewModel({...mock.presets,...repository},workspaceFixture().workspaceId,f=>{listeners.add(f);return()=>{listeners.delete(f);};});
  return {vm,listeners};
}
describe('personal library async boundaries',()=>{
  it('discards a pending list on disconnect and removes the observer',async()=>{
    const pending=deferred<Awaited<ReturnType<PresetRepository['listMine']>>>(),h=harness({listMine:()=>pending.promise});
    const off=h.vm.connect();off();pending.resolve({presets:[]});await settle();
    expect(h.vm.getSnapshot().status).toBe('loading');expect(h.listeners.size).toBe(0);
  });
  it('does not restore deleted-entry history after a library refresh',async()=>{
    const pending=deferred<Awaited<ReturnType<PresetRepository['listRevisions']>>>(),h=harness({listRevisions:()=>pending.promise});
    const off=h.vm.connect();await settle();
    const history=h.vm.loadHistory('deleted-preset');
    h.listeners.forEach(f=>f());await settle();
    pending.resolve({items:[presetFixture()]});await history;
    expect(h.vm.getSnapshot().histories['deleted-preset']).toBeUndefined();off();
  });
  it('shows a rejected import and suppresses errors from an abandoned screen',async()=>{
    const remove=deferred<void>(),h=harness({importRevision:vi.fn(async()=>{throw new Error('Invalid template document');}),
      remove:()=>remove.promise});
    const off=h.vm.connect();await settle();
    expect(await h.vm.importDocument({mapId:'private'})).toBeNull();
    expect(h.vm.getSnapshot().message).toBe('Invalid template document');
    const deleting=h.vm.remove('old');off();remove.reject(new Error('Late remove failure'));await deleting;
    expect(h.vm.getSnapshot().message).toBe('Invalid template document');
  });
});
