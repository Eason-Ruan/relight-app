import {registerDepthARTDemoRuntime} from '../../modules/spatial-relight/src/native';
import {createDepthARTRunner} from '../../modules/spatial-relight/src/depthart/runner';

// This is the only runtime edge into WebGPU. The product entry does not import
// this technical installer. Keep the worker graph eager: Worklets bundle mode
// must see its modules in the initial Metro bundle, including development.
registerDepthARTDemoRuntime(async native => createDepthARTRunner(native));
