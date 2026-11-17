import {describe,expect,it} from 'vitest';
import {pruneTemplatePlacements} from './templatePlacements';

describe('template application membership',()=>{
  it('prunes member/source pairs together without changing the saved reference',()=>{
    const cylinder={space:'arWorld' as const,center:{x:1,y:.75,z:-2},diameter:.6,height:1.5,yaw:.4};
    const placement={presetRevisionId:'preset-v1',cylinder,lightIds:['a','b','c'],sourceLightIds:['key','fill','rim']};
    expect(pruneTemplatePlacements([placement],['a','c'])).toEqual([{...placement,lightIds:['a','c'],sourceLightIds:['key','rim']}]);
    expect(placement.lightIds).toEqual(['a','b','c']);
  });
  it('retains an empty application for ambient-only history',()=>{
    const placement={presetRevisionId:'ambient-v1',cylinder:{space:'imageUV' as const,center:{x:0,y:0,z:1},diameter:.5,height:1,yaw:0},lightIds:[]};
    expect(pruneTemplatePlacements([placement],[])).toEqual([placement]);
  });
});
