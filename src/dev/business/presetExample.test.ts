import {describe,expect,it} from 'vitest';
import {runPresetExample} from './presetExample';
describe('personal preset integration example (real disk, scripted conversion only)',()=>{
  it('preserves versions/provenance across A-to-B preparation, saved capture and reopen',async()=>{
    const r=await runPresetExample();
    expect(r.missing).toBe('missingReference');
    expect(r.bHeadAfterPrepare).toBe(r.bBefore);
    expect(r.openedRevision).toBe(r.bSaved);
    expect(r.sourcePresetRevisionId).toBe(r.templateVersion);
    expect(r.reopenedSource).toBe(r.templateVersion);
    expect(r.templateNewHead).toBe(r.expectedNewHead);
    expect(r.templateNewHead).not.toBe(r.templateVersion);
    expect(r.historicalIntensity).toBe(0.6);
    expect(r.savedPosition).toEqual({x:5,y:0.8,z:-2});
    expect(r.foreignMapError).toBe('INVALID_INPUT');
    expect(r.unconfiguredError).toBe('NOT_IMPLEMENTED');
    console.info(JSON.stringify(r,null,2));
  });
});
