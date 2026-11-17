import {describe,expect,it} from 'vitest';
import {imageSnapshotFixture} from '../../dev/business/fixtures';
import {validateLightingSnapshot} from './validation';
import {isPhotoDepth,PHOTO_DEPTH_MAX,PHOTO_DEPTH_MIN} from './photoDepth';

describe('signed photo depth contract',()=>{
  it.each([PHOTO_DEPTH_MIN,Math.fround(PHOTO_DEPTH_MIN),-0.2,0,0.2,1,PHOTO_DEPTH_MAX])('accepts saved signed/legacy z %s without conversion',zPreview=>{
    expect(isPhotoDepth(zPreview)).toBe(true);
    const snapshot=imageSnapshotFixture();
    if(snapshot.lights[0].space !== 'imageUV') throw new Error('fixture');
    snapshot.lights[0].pose.zPreview=zPreview;
    expect(()=>validateLightingSnapshot(snapshot)).not.toThrow();
    expect(JSON.parse(JSON.stringify(snapshot)).lights[0].pose.zPreview).toBe(zPreview);
  });
  it.each([-0.6601,2.001,NaN,Infinity,-Infinity,null,'0'])('rejects invalid z %s',value=>{
    expect(isPhotoDepth(value)).toBe(false);
  });
});
