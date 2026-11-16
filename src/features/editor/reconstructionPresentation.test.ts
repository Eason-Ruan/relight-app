import {expect,it} from 'vitest';
import type {SceneMetrics} from '../../../modules/spatial-relight/src/types';
import {reconstructionMetricsText} from './reconstructionPresentation';
const metric:SceneMetrics={sessionId:'s',sceneEpoch:1,eventSeq:1,stateRevision:0,appliedDraftSeq:0,fps:12,coverage:1};
it('distinguishes image, presentation and inference rates without inventing unavailable GPU timings',()=>{
  const missing=reconstructionMetricsText(metric);
  expect(missing).toContain('画面 12.0 Hz');expect(missing).toContain('呈现/提交 — FPS');expect(missing).toContain('推理 — Hz');
  expect(missing).toContain('推理 GPU — ms');expect(missing).toContain('绘制 GPU — ms');
  const measured=reconstructionMetricsText({...metric,presentationFPS:60,inferenceFPS:5,inferenceGpuMilliseconds:84.2,gpuMilliseconds:3.1});
  expect(measured).toContain('呈现/提交 60.0 FPS');expect(measured).toContain('推理 5.0 Hz');
  expect(measured).toContain('推理 GPU 84.2 ms');expect(measured).toContain('绘制 GPU 3.1 ms');
});
it('hides unreliable pure fragment timing and previous-pipeline counters immediately',()=>{
  const previous={...metric,inferenceBackend:'typegpuMetal',gpuMilliseconds:138.32};
  expect(reconstructionMetricsText(previous,'typegpu')).toContain('绘制 GPU — ms');
  expect(reconstructionMetricsText({...previous,inferenceBackend:'typegpu'},'typegpuMetal')).toContain('绘制 GPU — ms');
  expect(reconstructionMetricsText(previous,'typegpuMetal')).toContain('绘制 GPU 138.3 ms');
});
