import {registerDepthARTDemoRuntime} from '../../modules/spatial-relight/src/native';

// This is the only runtime dependency edge into the WebGPU implementation.
// LightStudioRN's product entry does not import this technical demo installer.
registerDepthARTDemoRuntime(async native => {
  const {createDepthARTRunner} = await import('../../modules/spatial-relight/src/depthart/runner');
  return createDepthARTRunner(native);
});
