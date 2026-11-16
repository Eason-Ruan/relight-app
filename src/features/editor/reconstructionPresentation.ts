import type {ReconstructionPipeline,SceneMetrics} from '../../../modules/spatial-relight/src/types';

export const reconstructionPipelines: readonly [ReconstructionPipeline,string][] = [
  ['typegpu','① TypeGPU'],['typegpuMetal','② TypeGPU + Metal'],['coremlMetal','③ Core ML + Metal'],
];
const measured=(value:number|undefined,digits=1)=>value!==undefined&&Number.isFinite(value)?value.toFixed(digits):'—';
/** Missing counters stay missing. Presentation receipts, unique image updates
 * and completed predictions have different cadences and are shown separately. */
export function reconstructionMetricsText(metrics:SceneMetrics,pipeline?:ReconstructionPipeline):string {
  const active=pipeline??metrics.inferenceBackend;
  const stale=!!pipeline&&!!metrics.inferenceBackend&&metrics.inferenceBackend!==pipeline;
  // Physical-device render counters were incomplete. Never present a stale or
  // experimental fragment timestamp as a verified pure-pipeline GPU duration.
  const render=active==='typegpu'||stale?undefined:metrics.gpuMilliseconds;
  return `画面 ${measured(metrics.fps)} Hz · 呈现/提交 ${measured(metrics.presentationFPS)} FPS · 推理 ${measured(metrics.inferenceFPS)} Hz\n`+
    `推理 GPU ${measured(metrics.inferenceGpuMilliseconds)} ms · 绘制 GPU ${measured(render)} ms\n`+
    `推理链路 ${measured(metrics.inferenceMilliseconds)} ms · 深度年龄 ${measured(metrics.depthAgeMilliseconds,0)} ms`;
}
