import {describe,expect,it} from 'vitest';
import {templates} from '../../LightStudioRN/src/studio/data';
import {photoLightsToSnapshot} from './PhotoLighting';

describe('built-in templates carry valid light params',()=>{
  for(const t of templates){
    it(t.id,()=>{
      expect(t.lights?.length).toBeGreaterThan(0);
      const lights=(t.lights??[]).map((l,i)=>({
        id:`t-${t.id}-${i}`,u:l.u,v:l.v,zPreview:l.depth,intensity:l.intensity,
        rgb:(l.rgb??[1,1,1]) as [number,number,number],kind:l.kind,enabled:true,
        ...(l.areaWidth===undefined?{}:{areaWidth:l.areaWidth}),
        ...(l.areaHeight===undefined?{}:{areaHeight:l.areaHeight}),
        ...(l.softness===undefined?{}:{softness:l.softness}),
        ...(l.coneAngleDeg===undefined?{}:{coneAngleDeg:l.coneAngleDeg}),
        ...(l.colorTemperatureK===undefined?{}:{colorTemperatureK:l.colorTemperatureK}),
      }));
      const snapshot=photoLightsToSnapshot(lights as never);
      expect(snapshot.lights).toHaveLength(t.lights!.length);
    });
  }
});
