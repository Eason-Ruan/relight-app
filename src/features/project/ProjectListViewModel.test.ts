import {describe,expect,it,vi} from 'vitest';
import {ProjectListViewModel} from './ProjectListViewModel';
import {createMockBusinessServices} from '../../dev/business/mockServices';
import {workspaceFixture} from '../../dev/business/fixtures';
async function settle(){for(let i=0;i<20;i++)await Promise.resolve();}
describe('project list repository wiring',()=>{
  it('queries real service boundaries, refreshes on events and unsubscribes on leaving',async()=>{
    const s=createMockBusinessServices({workspace:workspaceFixture()});
    const listeners=new Set<()=>void>();
    const vm=new ProjectListViewModel({projects:s.projects,assets:s.assets,workspaceId:workspaceFixture().workspaceId,
      observeChanges:listener=>{listeners.add(listener);return()=>{listeners.delete(listener);};}});
    const off=vm.connect();await settle();expect(vm.getSnapshot().projects).toHaveLength(0);
    await vm.create('Portrait');listeners.forEach(f=>f());await settle();
    expect(vm.getSnapshot().projects?.[0].name).toBe('Portrait');
    const id=vm.getSnapshot().projects![0].projectId;
    await vm.loadHistory(id);expect(vm.getSnapshot().histories[id]).toHaveLength(0);
    off();off();expect(listeners.size).toBe(0);
  });
  it('discards an in-flight refresh result after disconnect',async()=>{
    const s=createMockBusinessServices({workspace:workspaceFixture()});
    let resolve!:(v:{projects:[]})=>void;
    const list=vi.fn(()=>new Promise<{projects:[]}>(r=>{resolve=r;}));
    const vm=new ProjectListViewModel({projects:{...s.projects,list},assets:s.assets,workspaceId:workspaceFixture().workspaceId,observeChanges:()=>()=>{}});
    const off=vm.connect();off();resolve({projects:[]});await settle();
    expect(vm.getSnapshot().status).toBe('loading');
  });
});
